import http from "node:http";
import { expect, test } from "@playwright/test";
import { startInviteServer, type InviteE2eServer } from "./invite-server";
import {
  installTurnstileWidgetStub,
  startMockEmbeddingServer,
  startMockSiteverifyServer,
  type MockEmbeddingServer,
  type MockSiteverifyServer,
} from "./mock-turnstile";

const TURNSTILE_TEST_SECRET = "e2e-turnstile-secret-key";
const VERIFICATION_SIGNING_SECRET =
  "e2e-reader-verification-signing-secret-32b";

function getStatusWithHost(
  baseUrl: string,
  path: string,
  host: string,
): Promise<number> {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { Host: host },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function turnstileEnv(
  siteverifyUrl: string,
  embeddingBaseUrl: string,
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    READER_ACCESS_MODE: "public",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_BOT_VERIFICATION_BYPASS: "",
    TURNSTILE_SITE_KEY: "0x4AAAAAAAe2esitekey",
    TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
    TURNSTILE_EXPECTED_HOSTNAMES: "127.0.0.1",
    TURNSTILE_SITEVERIFY_URL: siteverifyUrl,
    READER_VERIFICATION_SECRET: VERIFICATION_SIGNING_SECRET,
    READER_VERIFICATION_TTL_SECONDS: "1800",
    EMBEDDING_API_FORMAT: "openai",
    EMBEDDING_MODEL: "text-embedding-3-small",
    EMBEDDING_BASE_URL: embeddingBaseUrl,
    EMBEDDING_API_KEY: "e2e-mock-embedding-key",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "20",
    READER_PUBLIC_DAILY_LIMIT: "20",
    READER_GLOBAL_DAILY_LIMIT: "20",
    ...overrides,
  };
}

function assertTurnstileCsp(csp: string) {
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toMatch(/script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  expect(csp).toContain("frame-src https://challenges.cloudflare.com");
}

function assertStrictNoTurnstileCsp(csp: string) {
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("base-uri 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("challenges.cloudflare.com");
  expect(csp).not.toContain("frame-src");
}

test.describe.serial("public mode Turnstile browser flows", () => {
  let siteverify: MockSiteverifyServer;
  let embeddings: MockEmbeddingServer;
  let server: InviteE2eServer;

  test.beforeAll(async () => {
    siteverify = await startMockSiteverifyServer({
      expectedHostname: "127.0.0.1",
      expectedSecret: TURNSTILE_TEST_SECRET,
    });
    embeddings = await startMockEmbeddingServer();
    server = await startInviteServer(
      turnstileEnv(siteverify.url, embeddings.baseUrl),
    );
    await server.seedMatchingEmbedding({
      EMBEDDING_API_FORMAT: "openai",
      EMBEDDING_MODEL: "text-embedding-3-small",
      EMBEDDING_BASE_URL: embeddings.baseUrl,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
    await embeddings?.close();
    await siteverify?.close();
  });

  test("landing / verifies quietly via managed Turnstile, sets HttpOnly cookie, reuses cookie across questions, and applies conditional CSP", async ({
    browser,
  }) => {
    siteverify.resetCalls();
    embeddings.resetCalls();

    const context = await browser.newContext();
    const page = await context.newPage();
    await installTurnstileWidgetStub(page, { mode: "auto-pass" });

    const landingResponse = await page.goto(`${server.baseUrl}/`);
    assertTurnstileCsp(
      landingResponse?.headers()["content-security-policy"] ?? "",
    );

    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByLabel("Your question")).toBeVisible();

    await page.getByLabel("Your question").fill("Housing costs?");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page).toHaveURL(/\/ask\?q=Housing\+costs%3F&p=339848&l=en$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Housing costs?" }),
    ).toBeVisible();
    await expect(page.locator("[data-ask-skeleton='true']")).toBeHidden();

    expect(siteverify.calls).toHaveLength(1);
    const cookies = await context.cookies(server.baseUrl);
    const verifiedCookie = cookies.find(
      (cookie) => cookie.name === "klarantwort_verified",
    );
    expect(verifiedCookie).toBeDefined();
    expect(verifiedCookie?.httpOnly).toBe(true);
    expect(verifiedCookie?.sameSite).toBe("Lax");

    // Reload / to clear client state: signed cookie prevents widget remount and re-challenge.
    await page.goto(`${server.baseUrl}/`);
    await expect(page.getByLabel("Your question")).toBeVisible();
    const renderCountAfterReload = await page.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0,
    );
    expect(renderCountAfterReload).toBe(0);

    await page.getByLabel("Your question").fill("Grid charges?");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(page).toHaveURL(/\/ask\?q=Grid\+charges%3F&p=339848&l=en$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Grid charges?" }),
    ).toBeVisible();
    await expect(page.locator("[data-ask-skeleton='true']")).toBeHidden();
    expect(siteverify.calls).toHaveLength(1);

    await context.close();
  });

  test("verification failure and expiry on / do not auto-reset, keep typed question intact in EN/DE, and spend zero model/DB quota", async ({
    browser,
  }) => {
    // 1. Failure flow (fail-then-pass) staying on EN verifies zero auto-reset until Retry.
    siteverify.resetCalls();
    embeddings.resetCalls();
    const failUsageBefore = await server.getGlobalUsageCount();

    const failContext = await browser.newContext();
    const failPage = await failContext.newPage();
    await installTurnstileWidgetStub(failPage, { mode: "fail-then-pass" });

    await failPage.goto(`${server.baseUrl}/`);
    await failPage.getByRole("button", { name: "Understood" }).click();
    const failInput = failPage.getByLabel("Your question");
    await failInput.fill("Electricity grid charges?");
    await failPage.getByRole("button", { name: "Ask" }).click();

    await expect(
      failPage.getByText("We could not verify your browser. Please try again."),
    ).toBeVisible();
    await expect(failInput).toHaveValue("Electricity grid charges?");
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(failUsageBefore);

    await failPage.waitForTimeout(150);
    const failResetsBeforeRetry = await failPage.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { resetCount: number };
          }
        ).__mockTurnstile?.resetCount ?? 0,
    );
    expect(failResetsBeforeRetry).toBe(0);

    // Retry resets once and succeeds with the freshly issued token.
    await failPage.getByRole("button", { name: "Try again" }).click();
    await expect(failPage).toHaveURL(
      /\/ask\?q=Electricity\+grid\+charges%3F&p=339848&l=en$/,
    );
    await expect(failPage.locator("[data-ask-skeleton='true']")).toBeHidden();
    const failResetsAfterRetry = await failPage.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { resetCount: number };
          }
        ).__mockTurnstile?.resetCount ?? 0,
    );
    expect(failResetsAfterRetry).toBe(1);
    await failContext.close();

    // 2. Expiry flow (manual mode): idle expiry stays silent; expiry while submitting shows calm retryable error with zero auto-reset.
    embeddings.resetCalls();
    const expireUsageBefore = await server.getGlobalUsageCount();
    const expireContext = await browser.newContext();
    const expirePage = await expireContext.newPage();
    await installTurnstileWidgetStub(expirePage, { mode: "manual" });

    await expirePage.goto(`${server.baseUrl}/`);
    await expirePage.getByRole("button", { name: "Understood" }).click();
    await expirePage.getByLabel("Your question").fill("Housing policy?");

    await expirePage.waitForFunction(
      () =>
        ((
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0) >= 1,
    );
    // Idle expiry on an unsubmitted draft must NOT flash an error alert or auto-reset.
    await expirePage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerExpire: () => void };
        }
      ).__mockTurnstile?.triggerExpire();
    });
    await expirePage.waitForTimeout(100);
    await expect(
      expirePage.getByText("Your browser check expired. Please try again."),
    ).toBeHidden();
    expect(
      await expirePage.evaluate(
        () =>
          (
            window as unknown as {
              __mockTurnstile?: { resetCount: number };
            }
          ).__mockTurnstile?.resetCount ?? 0,
      ),
    ).toBe(0);
    await expireContext.close();

    // Submit while pending, then trigger expiry during active verification:
    // zero auto-reset occurs until Retry is clicked, then Retry resets once and succeeds.
    const activeExpireContext = await browser.newContext();
    const activeExpirePage = await activeExpireContext.newPage();
    await installTurnstileWidgetStub(activeExpirePage, { mode: "manual" });
    await activeExpirePage.goto(`${server.baseUrl}/`);
    await activeExpirePage.getByRole("button", { name: "Understood" }).click();
    await activeExpirePage.getByLabel("Your question").fill("Housing policy?");
    await activeExpirePage.waitForFunction(
      () =>
        ((
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0) >= 1,
    );

    await activeExpirePage.getByRole("button", { name: "Ask" }).click();
    await expect(
      activeExpirePage.getByRole("button", { name: "Verifying" }),
    ).toBeDisabled();
    await activeExpirePage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerExpire: () => void };
        }
      ).__mockTurnstile?.triggerExpire();
    });

    await expect(
      activeExpirePage.getByText(
        "Your browser check expired. Please try again.",
      ),
    ).toBeVisible();
    await expect(activeExpirePage.getByLabel("Your question")).toHaveValue(
      "Housing policy?",
    );
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(expireUsageBefore);

    const expireResetsBeforeRetry = await activeExpirePage.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { resetCount: number };
          }
        ).__mockTurnstile?.resetCount ?? 0,
    );
    expect(expireResetsBeforeRetry).toBe(0);

    await activeExpirePage.getByRole("button", { name: "Try again" }).click();
    await expect(activeExpirePage).toHaveURL(
      /\/ask\?q=Housing\+policy%3F&p=339848&l=en$/,
    );
    await expect(
      activeExpirePage.locator("[data-ask-skeleton='true']"),
    ).toBeHidden();
    expect(
      await activeExpirePage.evaluate(
        () =>
          (
            window as unknown as {
              __mockTurnstile?: { resetCount: number };
            }
          ).__mockTurnstile?.resetCount ?? 0,
      ),
    ).toBe(1);
    await activeExpireContext.close();
  });

  test("error-callback does not loop on / or /ask, interactive callback after Ask stays calm, and Retry recovers", async ({
    browser,
  }) => {
    siteverify.resetCalls();
    embeddings.resetCalls();
    const usageBefore = await server.getGlobalUsageCount();

    // 1. error-callback on / does not auto-reset and Retry recovers.
    const landingErrContext = await browser.newContext();
    const landingErrPage = await landingErrContext.newPage();
    await installTurnstileWidgetStub(landingErrPage, { mode: "manual" });
    await landingErrPage.goto(`${server.baseUrl}/`);
    await landingErrPage.getByRole("button", { name: "Understood" }).click();
    await landingErrPage.getByLabel("Your question").fill("Grid policy?");
    await landingErrPage.waitForFunction(
      () =>
        ((
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0) >= 1,
    );
    await landingErrPage.getByRole("button", { name: "Ask" }).click();
    await landingErrPage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerError: () => void };
        }
      ).__mockTurnstile?.triggerError();
    });
    await expect(
      landingErrPage.getByText(
        "We could not verify your browser. Please try again.",
      ),
    ).toBeVisible();
    await landingErrPage.waitForTimeout(200);
    expect(
      await landingErrPage.evaluate(
        () =>
          (
            window as unknown as {
              __mockTurnstile?: { resetCount: number };
            }
          ).__mockTurnstile?.resetCount ?? 0,
      ),
    ).toBe(0);
    await landingErrPage.getByRole("button", { name: "Try again" }).click();
    await expect(landingErrPage).toHaveURL(
      /\/ask\?q=Grid\+policy%3F&p=339848&l=en$/,
    );
    await expect(
      landingErrPage.locator("[data-ask-skeleton='true']"),
    ).toBeHidden();
    await landingErrContext.close();

    // 2. before-interactive-callback firing AFTER Ask is clicked on / shows calm role="status" and auto-submits on solve.
    const interactiveContext = await browser.newContext();
    const interactivePage = await interactiveContext.newPage();
    await installTurnstileWidgetStub(interactivePage, { mode: "manual" });
    await interactivePage.goto(`${server.baseUrl}/`);
    await interactivePage.getByRole("button", { name: "Understood" }).click();
    await interactivePage.getByLabel("Your question").fill("Solar incentives?");
    await interactivePage.waitForFunction(
      () =>
        ((
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0) >= 1,
    );
    await interactivePage.getByRole("button", { name: "Ask" }).click();
    await interactivePage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerBeforeInteractive: () => void };
        }
      ).__mockTurnstile?.triggerBeforeInteractive();
    });
    await expect(
      interactivePage
        .locator('[role="status"]')
        .filter({ hasText: "Please complete the quick browser check" }),
    ).toBeVisible();
    await expect(
      interactivePage.locator("main").getByRole("alert"),
    ).toHaveCount(0);
    await interactivePage.locator("[data-mock-turnstile-btn='true']").click();
    await expect(interactivePage).toHaveURL(
      /\/ask\?q=Solar\+incentives%3F&p=339848&l=en$/,
    );
    await expect(
      interactivePage.locator("[data-ask-skeleton='true']"),
    ).toBeHidden();
    await interactiveContext.close();

    // 3. error-callback on cold /ask does not loop, spends zero embeddings before Retry, and Retry recovers.
    const askErrContext = await browser.newContext();
    const askErrPage = await askErrContext.newPage();
    const askEmbeddingsBefore = embeddings.getCallCount();
    await installTurnstileWidgetStub(askErrPage, { mode: "manual" });
    await askErrPage.goto(
      `${server.baseUrl}/ask?q=Stromnetzentgelte+Fehler&l=de`,
    );
    await askErrPage.waitForFunction(
      () =>
        ((
          window as unknown as {
            __mockTurnstile?: { renderCount: number };
          }
        ).__mockTurnstile?.renderCount ?? 0) >= 1,
    );
    await askErrPage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerError: () => void };
        }
      ).__mockTurnstile?.triggerError();
    });
    await expect(
      askErrPage.getByText(
        "Ihr Browser konnte nicht bestätigt werden. Bitte versuchen Sie es erneut.",
      ),
    ).toBeVisible();
    await askErrPage.waitForTimeout(200);
    expect(
      await askErrPage.evaluate(
        () =>
          (
            window as unknown as {
              __mockTurnstile?: { resetCount: number };
            }
          ).__mockTurnstile?.resetCount ?? 0,
      ),
    ).toBe(0);
    expect(embeddings.getCallCount()).toBe(askEmbeddingsBefore);
    await askErrPage.getByRole("button", { name: "Erneut versuchen" }).click();
    await expect(
      askErrPage.getByRole("heading", {
        level: 2,
        name: "Kurze Prüfung vor dem Laden Ihrer Antwort",
      }),
    ).toBeHidden();
    await expect(askErrPage.getByTestId("daily-quota")).toBeVisible();
    await expect(askErrPage.locator("[data-ask-skeleton='true']")).toBeHidden();
    await askErrContext.close();

    // 4. Cold /ask interstitial with a #fragment reloads from server and preserves query params + hash.
    const hashContext = await browser.newContext();
    const hashPage = await hashContext.newPage();
    await installTurnstileWidgetStub(hashPage, { mode: "auto-pass" });
    const hashUrl = `${server.baseUrl}/ask?q=Stromnetzentgelte+Anker&l=de&m=detailed&a=1&p=339848#answer-section`;
    await hashPage.goto(hashUrl);
    await expect(hashPage).toHaveURL(hashUrl);
    await expect(
      hashPage.getByRole("heading", {
        level: 2,
        name: "Kurze Prüfung vor dem Laden Ihrer Antwort",
      }),
    ).toBeHidden();
    await expect(hashPage.getByTestId("daily-quota")).toBeVisible();
    await expect(hashPage.locator("[data-ask-skeleton='true']")).toBeHidden();
    await hashContext.close();

    // 5. Siteverify failure on cold /ask surfaces error, does not auto-reset, and Retry recovers.
    const askVerifyFailContext = await browser.newContext();
    const askVerifyFailPage = await askVerifyFailContext.newPage();
    await installTurnstileWidgetStub(askVerifyFailPage, {
      mode: "fail-then-pass",
    });
    const askVerifyFailEmbeddingsBefore = embeddings.getCallCount();
    await askVerifyFailPage.goto(
      `${server.baseUrl}/ask?q=Electricity+grid+retry&l=en`,
    );
    await expect(
      askVerifyFailPage.getByText(
        "We could not verify your browser. Please try again.",
      ),
    ).toBeVisible();
    await askVerifyFailPage.waitForTimeout(150);
    expect(
      await askVerifyFailPage.evaluate(
        () =>
          (
            window as unknown as {
              __mockTurnstile?: { resetCount: number };
            }
          ).__mockTurnstile?.resetCount ?? 0,
      ),
    ).toBe(0);
    expect(embeddings.getCallCount()).toBe(askVerifyFailEmbeddingsBefore);
    await askVerifyFailPage.getByRole("button", { name: "Try again" }).click();
    await expect(
      askVerifyFailPage.getByRole("heading", {
        level: 2,
        name: "Quick check before loading your answer",
      }),
    ).toBeHidden();
    await expect(askVerifyFailPage.getByTestId("daily-quota")).toBeVisible();
    await expect(
      askVerifyFailPage.locator("[data-ask-skeleton='true']"),
    ).toBeHidden();
    await askVerifyFailContext.close();

    expect(await server.getGlobalUsageCount()).toBeGreaterThanOrEqual(
      usageBefore,
    );
  });

  test("blocked Turnstile CDN script surfaces calm verification_unavailable on / and /ask with zero spend", async ({
    browser,
  }) => {
    siteverify.resetCalls();
    embeddings.resetCalls();
    const usageBefore = await server.getGlobalUsageCount();

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route(
      "https://challenges.cloudflare.com/turnstile/v0/api.js*",
      (route) => route.abort("failed"),
    );

    await page.goto(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await page.getByLabel("Your question").fill("Unavailable check?");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(
      page.locator('[role="status"]').filter({
        hasText: "Browser verification is temporarily unavailable.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

    await page.goto(`${server.baseUrl}/ask?q=Stromnetzentgelte+Offline&l=en`);
    await expect(
      page.locator('[role="status"]').filter({
        hasText: "Browser verification is temporarily unavailable.",
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

    expect(siteverify.calls).toHaveLength(0);
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(usageBefore);
    await context.close();
  });

  test("cold /ask interstitial works with no-JS fallback, 320px keyboard-only JS flow, and preserves all query parameters", async ({
    browser,
  }) => {
    siteverify.resetCalls();
    embeddings.resetCalls();
    const usageBefore = await server.getGlobalUsageCount();

    const targetEn = `${server.baseUrl}/ask?q=Stromnetzentgelte&l=en&m=detailed&a=1&p=339848`;
    const targetDe = `${server.baseUrl}/ask?q=Stromnetzentgelte&l=de&m=detailed&a=1&p=339848`;

    // No-JS fallback (EN and DE) with zero DB/model spend.
    const noJsContext = await browser.newContext({ javaScriptEnabled: false });
    const noJsPage = await noJsContext.newPage();

    const noJsEnRes = await noJsPage.goto(targetEn);
    expect(noJsEnRes?.status()).toBe(200);
    assertTurnstileCsp(noJsEnRes?.headers()["content-security-policy"] ?? "");
    await expect(
      noJsPage.getByRole("heading", { level: 1, name: "Stromnetzentgelte" }),
    ).toBeVisible();
    const noJsEnHtml = (await noJsEnRes?.text()) ?? "";
    expect(noJsEnHtml).toContain("<noscript>");
    expect(noJsEnHtml).toContain(
      "Browser verification requires JavaScript to load this answer.",
    );
    expect(noJsEnHtml).toContain("/source");

    const noJsDeRes = await noJsPage.goto(targetDe);
    expect(noJsDeRes?.status()).toBe(200);
    const noJsDeHtml = (await noJsDeRes?.text()) ?? "";
    expect(noJsDeHtml).toContain("<noscript>");
    expect(noJsDeHtml).toContain(
      "Für die Browser-Prüfung zum Laden dieser Antwort wird JavaScript benötigt.",
    );
    expect(noJsDeHtml).toContain("/source");
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(usageBefore);
    await noJsContext.close();

    // JS interstitial at 320 px mobile viewport with keyboard-only interaction.
    const jsContext = await browser.newContext({
      viewport: { width: 320, height: 640 },
    });
    const jsPage = await jsContext.newPage();
    await installTurnstileWidgetStub(jsPage, { mode: "interactive" });

    const jsRes = await jsPage.goto(targetEn);
    expect(jsRes?.status()).toBe(200);
    assertTurnstileCsp(jsRes?.headers()["content-security-policy"] ?? "");
    await expect(
      jsPage.getByRole("heading", { level: 1, name: "Stromnetzentgelte" }),
    ).toBeVisible();
    await expect(
      jsPage.getByRole("heading", {
        level: 2,
        name: "Quick check before loading your answer",
      }),
    ).toBeVisible();
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(usageBefore);

    const askOverflow = await jsPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(askOverflow).toBe(false);

    // Switch language to DE and verify all query parameters stay intact.
    await jsPage.getByRole("link", { name: "DE", exact: true }).click();
    await expect(jsPage).toHaveURL(targetDe);
    await expect(
      jsPage.getByRole("heading", {
        level: 2,
        name: "Kurze Prüfung vor dem Laden Ihrer Antwort",
      }),
    ).toBeVisible();

    const verifyBtn = jsPage.locator("[data-mock-turnstile-btn='true']");
    await expect(verifyBtn).toBeVisible();
    for (let step = 0; step < 16; step++) {
      await jsPage.keyboard.press("Tab");
      if (await verifyBtn.evaluate((el) => document.activeElement === el)) {
        break;
      }
    }
    await expect(verifyBtn).toBeFocused();
    await jsPage.keyboard.press("Enter");

    await expect(jsPage).toHaveURL(targetDe);
    await expect(
      jsPage.getByRole("heading", {
        level: 2,
        name: "Kurze Prüfung vor dem Laden Ihrer Antwort",
      }),
    ).toBeHidden();
    await expect(jsPage.getByTestId("daily-quota")).toBeVisible();
    await expect(jsPage.locator("[data-ask-skeleton='true']")).toBeHidden();
    await expect(
      jsPage.getByRole("heading", { level: 1, name: "Stromnetzentgelte" }),
    ).toBeVisible();
    expect(siteverify.calls).toHaveLength(1);
    expect(embeddings.getCallCount()).toBeGreaterThanOrEqual(1);
    await expect
      .poll(() => server.getGlobalUsageCount())
      .toBeGreaterThan(usageBefore);
    await jsContext.close();

    // Fresh 320px context for unverified landing page keyboard-only flow with active Turnstile widget.
    const landingContext = await browser.newContext({
      viewport: { width: 320, height: 640 },
    });
    const landingPage = await landingContext.newPage();
    await installTurnstileWidgetStub(landingPage, { mode: "interactive" });
    await landingPage.goto(`${server.baseUrl}/`);
    await landingPage.getByRole("button", { name: "Understood" }).click();
    const landingOverflow = await landingPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(landingOverflow).toBe(false);

    const questionInput = landingPage.getByLabel("Your question");
    for (let step = 0; step < 16; step++) {
      await landingPage.keyboard.press("Tab");
      if (await questionInput.evaluate((el) => document.activeElement === el)) {
        break;
      }
    }
    await expect(questionInput).toBeFocused();
    await landingPage.keyboard.type("Keyboard test?");
    await landingPage.keyboard.press("Enter");

    const landingVerifyBtn = landingPage.locator(
      "[data-mock-turnstile-btn='true']",
    );
    await expect(landingVerifyBtn).toBeVisible();
    for (let step = 0; step < 16; step++) {
      await landingPage.keyboard.press("Tab");
      if (
        await landingVerifyBtn.evaluate((el) => document.activeElement === el)
      ) {
        break;
      }
    }
    await expect(landingVerifyBtn).toBeFocused();
    await landingPage.keyboard.press("Enter");

    await expect(landingPage).toHaveURL(
      /\/ask\?q=Keyboard\+test%3F&p=339848&l=en$/,
    );
    await expect(
      landingPage.locator("[data-ask-skeleton='true']"),
    ).toBeHidden();
    await landingContext.close();
  });

  test("/source/* stays unchallenged with strict CSP, and operator routes return 403 off loopback", async ({
    page,
  }) => {
    for (const sourcePath of [
      "/source/step/701888",
      "/source/proceeding/339848",
      "/source/document/291709",
    ]) {
      const response = await page.request.get(
        `${server.baseUrl}${sourcePath}`,
        { maxRedirects: 0 },
      );
      expect(response.status()).toBe(200);
      assertStrictNoTurnstileCsp(
        response.headers()["content-security-policy"] ?? "",
      );
    }

    for (const opPath of [
      "/admin",
      "/api/collect",
      "/ask/fixtures/supported",
    ]) {
      expect(
        await getStatusWithHost(server.baseUrl, opPath, "klarantwort.app"),
      ).toBe(403);
    }
  });
});

test.describe
  .serial("public Turnstile layered throttling and pause mode", () => {
  let siteverify: MockSiteverifyServer;
  let embeddings: MockEmbeddingServer;

  test.beforeAll(async () => {
    siteverify = await startMockSiteverifyServer({
      expectedHostname: "127.0.0.1",
      expectedSecret: TURNSTILE_TEST_SECRET,
    });
    embeddings = await startMockEmbeddingServer();
  });

  test.afterAll(async () => {
    await embeddings?.close();
    await siteverify?.close();
  });

  test("per-IP 429 burst throttling, personal daily counter, and opaque global ReaderUsageDay cap work behind active Turnstile", async ({
    browser,
  }) => {
    const cappedServer = await startInviteServer(
      turnstileEnv(siteverify.url, embeddings.baseUrl, {
        READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "2",
        READER_PUBLIC_DAILY_LIMIT: "20",
        READER_GLOBAL_DAILY_LIMIT: "1",
      }),
    );
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await installTurnstileWidgetStub(page, { mode: "auto-pass" });

      // Mint a valid verification cookie for client IP 203.0.113.77.
      const verifyRes = await page.request.post(
        `${cappedServer.baseUrl}/api/verify-human`,
        {
          headers: {
            origin: cappedServer.baseUrl,
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.77",
          },
          data: { token: "mock-valid-burst-1" },
        },
      );
      expect(verifyRes.status()).toBe(200);
      const setCookie = verifyRes.headers()["set-cookie"] ?? "";
      const cookiePair = setCookie.split(";")[0] ?? "";

      // Two /api/select calls pass burst admission; third returns 429 with Retry-After.
      const selectCall = (question: string) =>
        page.request.post(`${cappedServer.baseUrl}/api/select`, {
          headers: {
            origin: cappedServer.baseUrl,
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.77",
            cookie: cookiePair,
          },
          data: { question },
        });
      expect((await selectCall("Burst question one?")).status()).not.toBe(429);
      expect((await selectCall("Burst question two?")).status()).not.toBe(429);
      const burstBlocked = await selectCall("Burst question three?");
      expect(burstBlocked.status()).toBe(429);
      expect(Number(burstBlocked.headers()["retry-after"])).toBeGreaterThan(0);
      const burstBody = await burstBlocked.text();
      expect(burstBody).not.toMatch(/preview|vorschau|global|\d/i);

      // Fresh browser session completes Turnstile and spends the single global slot.
      await page.goto(`${cappedServer.baseUrl}/ask?q=Global+slot+one&l=en`);
      await expect(page.getByTestId("daily-quota")).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 1, name: "Global slot one" }),
      ).toBeVisible();
      await expect(page.locator("[data-ask-skeleton='true']")).toBeHidden();
      await expect(page.locator('#ask-notice[role="status"]')).toBeHidden();
      await expect.poll(() => cappedServer.getGlobalUsageCount()).toBe(1);

      // Second uncached question hits opaque global ReaderUsageDay cap while personal counter shows personal allowance.
      await page.goto(`${cappedServer.baseUrl}/ask?q=Global+slot+two&l=en`);
      const askNotice = page.locator('#ask-notice[role="status"]');
      await expect(askNotice).toContainText(
        "Klarantwort has reached its capacity for now.",
      );
      expect((await askNotice.textContent()) ?? "").not.toMatch(
        /preview|vorschau|global|\d/i,
      );
      await expect(page.getByTestId("daily-quota")).toHaveText(
        "19 of 20 questions left today",
      );

      await context.close();
    } finally {
      await cappedServer.stop();
    }
  });

  test("READER_ACCESS_MODE=disabled pauses /, /ask, and APIs with 503 and strips Turnstile origins from CSP", async ({
    page,
  }) => {
    const pausedServer = await startInviteServer(
      turnstileEnv(siteverify.url, embeddings.baseUrl, {
        READER_ACCESS_MODE: "disabled",
      }),
    );
    try {
      const landingRes = await page.goto(`${pausedServer.baseUrl}/`);
      assertStrictNoTurnstileCsp(
        landingRes?.headers()["content-security-policy"] ?? "",
      );
      await page.getByRole("button", { name: "Understood" }).click();
      await expect(
        page.getByText("Klarantwort is temporarily paused."),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask" })).toBeDisabled();

      const askRes = await page.goto(
        `${pausedServer.baseUrl}/ask?q=Housing+costs&l=en`,
      );
      assertStrictNoTurnstileCsp(
        askRes?.headers()["content-security-policy"] ?? "",
      );
      await expect(page.locator('#ask-notice[role="status"]')).toContainText(
        "Klarantwort is temporarily paused.",
      );

      for (const [path, body] of [
        ["/api/verify-human", { token: "mock-valid-1" }],
        ["/api/select", { question: "Housing costs?" }],
      ] as const) {
        const res = await page.request.post(`${pausedServer.baseUrl}${path}`, {
          headers: {
            origin: pausedServer.baseUrl,
            "content-type": "application/json",
          },
          data: body,
        });
        expect(res.status()).toBe(503);
      }
    } finally {
      await pausedServer.stop();
    }
  });
});
