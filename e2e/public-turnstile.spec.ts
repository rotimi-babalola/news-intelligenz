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

  test("verification failure and expiry on / reset widget cleanly, keep typed question intact in EN/DE, and spend zero model/DB quota", async ({
    browser,
  }) => {
    // 1. Failure flow (fail-then-pass)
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

    const failResets = await failPage.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { resetCount: number };
          }
        ).__mockTurnstile?.resetCount ?? 0,
    );
    expect(failResets).toBeGreaterThanOrEqual(1);

    // Switch to DE and confirm calm localized copy + preserved question.
    await failPage.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      failPage.getByText(
        "Ihr Browser konnte nicht bestätigt werden. Bitte versuchen Sie es erneut.",
      ),
    ).toBeVisible();
    await expect(failPage.getByLabel("Ihre Frage")).toHaveValue(
      "Electricity grid charges?",
    );

    // Retry succeeds with the freshly issued token after widget reset.
    await failPage.getByRole("button", { name: "Erneut versuchen" }).click();
    await expect(failPage).toHaveURL(
      /\/ask\?q=Electricity\+grid\+charges%3F&p=339848&l=de$/,
    );
    await expect(failPage.locator("[data-ask-skeleton='true']")).toBeHidden();
    await failContext.close();

    // 2. Expiry flow (expire-then-pass)
    embeddings.resetCalls();
    const expireUsageBefore = await server.getGlobalUsageCount();
    const expireContext = await browser.newContext();
    const expirePage = await expireContext.newPage();
    await installTurnstileWidgetStub(expirePage, { mode: "expire-then-pass" });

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
    await expirePage.evaluate(() => {
      (
        window as unknown as {
          __mockTurnstile?: { triggerExpire: () => void };
        }
      ).__mockTurnstile?.triggerExpire();
    });

    await expect(
      expirePage.getByText("Your browser check expired. Please try again."),
    ).toBeVisible();
    await expect(expirePage.getByLabel("Your question")).toHaveValue(
      "Housing policy?",
    );
    expect(embeddings.getCallCount()).toBe(0);
    expect(await server.getGlobalUsageCount()).toBe(expireUsageBefore);

    const expireResets = await expirePage.evaluate(
      () =>
        (
          window as unknown as {
            __mockTurnstile?: { resetCount: number };
          }
        ).__mockTurnstile?.resetCount ?? 0,
    );
    expect(expireResets).toBeGreaterThanOrEqual(1);

    await expirePage.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      expirePage.getByText(
        "Ihre Browser-Prüfung ist abgelaufen. Bitte versuchen Sie es erneut.",
      ),
    ).toBeVisible();
    await expirePage.getByRole("button", { name: "Erneut versuchen" }).click();
    await expect(expirePage).toHaveURL(
      /\/ask\?q=Housing\+policy%3F&p=339848&l=de$/,
    );
    await expect(expirePage.locator("[data-ask-skeleton='true']")).toBeHidden();
    await expireContext.close();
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
