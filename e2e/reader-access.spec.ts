import http from "node:http";
import { expect, test } from "@playwright/test";
import { startInviteServer, type InviteE2eServer } from "./invite-server";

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

test.describe.serial("private invite /access unlock flow", () => {
  let server: InviteE2eServer;

  test.beforeAll(async () => {
    server = await startInviteServer();
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("unauthenticated / redirects to /access, valid invite unlocks /, and Sign out re-gates /", async ({
    page,
  }) => {
    const invite = await server.issueInvite("Landing tester");

    await page.goto(`${server.baseUrl}/`);
    await expect(page).toHaveURL(`${server.baseUrl}/access`);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Enter your invite code to ask Klarantwort.",
      }),
    ).toBeVisible();

    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByLabel("Your question")).toBeVisible();

    // Sign out via /access (DELETE /api/access) clears the session cookie and re-gates /.
    await page.goto(`${server.baseUrl}/access`);
    await expect(
      page.getByText(
        "An active invite session is currently stored on this device.",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/access`);
    await expect(
      page.getByText(
        "An active invite session is currently stored on this device.",
      ),
    ).toBeHidden();

    await page.goto(`${server.baseUrl}/`);
    await expect(page).toHaveURL(`${server.baseUrl}/access`);
  });

  test("unauthenticated deep /ask link returns to that exact /ask page after unlocking", async ({
    page,
  }) => {
    const invite = await server.issueInvite("Deep-link tester");
    const target = `${server.baseUrl}/ask?q=Which+plans+aim+to+lower+housing+costs%3F&l=en`;

    await page.goto(target);
    await expect(page).toHaveURL(/\/access\?next=%2Fask%3F/);

    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page).toHaveURL(target);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Which plans aim to lower housing costs?",
      }),
    ).toBeVisible();
  });

  test("invalid and revoked codes show accessible bilingual errors, and mid-session revocation blocks the next visit", async ({
    page,
  }) => {
    const invite = await server.issueInvite("Revocable tester");

    await page.goto(`${server.baseUrl}/access`);
    await page
      .getByLabel("Invite code", { exact: true })
      .fill("not-a-valid-invite-code");
    await page.getByRole("button", { name: "Continue" }).click();

    const alert = page.getByRole("main").getByRole("alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("That invite code is not valid.");

    // Switch language to DE and confirm German copy renders.
    await page.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Geben Sie Ihren Einladungscode ein, um Klarantwort zu nutzen.",
      }),
    ).toBeVisible();
    await expect(alert).toContainText(
      "Dieser Einladungscode ist nicht gültig.",
    );

    // Unlock cleanly, then revoke the invite mid-session.
    await page.getByLabel("Einladungscode", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Weiter" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/`);

    await server.revokeInvite(invite.id);
    await page.reload();
    await expect(page).toHaveURL(`${server.baseUrl}/access`);

    // Re-entering the revoked code fails with the same generic invalid error.
    await page.getByLabel("Einladungscode", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Weiter" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Dieser Einladungscode ist nicht gültig.",
    );
  });

  test("/access works with JavaScript disabled via native form POST and 303 redirect", async ({
    browser,
  }) => {
    const invite = await server.issueInvite("No-JS tester");
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();

    const target = `${server.baseUrl}/ask?q=Grid+charges&l=en`;
    await page.goto(target);
    await expect(page).toHaveURL(/\/access\?next=%2Fask%3F/);

    // Invalid code submits natively and redirects back with ?error=invalid.
    await page.getByLabel("Invite code", { exact: true }).fill("wrong-code");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/access\?error=invalid/);
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "That invite code is not valid.",
    );

    // Valid code unlocks via 303 redirect to the preserved /ask target.
    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(target);
    await expect(
      page.getByRole("heading", { level: 1, name: "Grid charges" }),
    ).toBeVisible();

    await context.close();
  });

  test("/access works keyboard-only at 320 px width without horizontal overflow, and /source routes stay public", async ({
    page,
  }) => {
    const invite = await server.issueInvite("Mobile keyboard tester");
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${server.baseUrl}/access`);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);

    const submitBox = await page
      .getByRole("button", { name: "Continue" })
      .boundingBox();
    expect(submitBox).not.toBeNull();
    expect(submitBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Keyboard-only Tab traversal to the invite input and Enter submit.
    const codeInput = page.getByLabel("Invite code", { exact: true });
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press("Tab");
      if (await codeInput.evaluate((el) => document.activeElement === el)) {
        break;
      }
    }
    await expect(codeInput).toBeFocused();
    await page.keyboard.type(invite.token);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${server.baseUrl}/`);

    // Public cited source routes render HTTP 200 without an invite cookie.
    await page.context().clearCookies();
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
    }
  });

  test("reaching an invite's daily limit updates the personal counter and renders calm EN/DE notices on /ask and /", async ({
    page,
  }) => {
    const invite = await server.issueInvite("One-question tester", 1);

    await page.goto(`${server.baseUrl}/access`);
    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "1 question of 1 left today",
    );

    // Check 320 px mobile layout with counter visible.
    await page.setViewportSize({ width: 320, height: 640 });
    const landingOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(landingOverflow).toBe(false);

    // First question consumes the single daily slot.
    await page.goto(`${server.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Housing costs" }),
    ).toBeVisible();
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "0 of 1 questions left today",
    );
    const askOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(askOverflow).toBe(false);

    // Second question is refused cleanly with the personal daily limit notice on /ask.
    await page.goto(`${server.baseUrl}/ask?q=Grid+charges&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Grid charges" }),
    ).toBeVisible();
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "You have used all of your questions for today.",
    );
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "tomorrow (UTC)",
    );
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "/source",
    );
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "0 of 1 questions left today",
    );

    // Submitting on / also refuses before any embedding call and shows calm EN/DE status copy.
    await page.goto(`${server.baseUrl}/`);
    await page.getByLabel("Your question").fill("Electricity grid charges?");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(
      page.getByText("You have used all of your questions for today."),
    ).toBeVisible();
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "0 of 1 questions left today",
    );

    await page.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      page.getByText("Sie haben alle Ihre Fragen für heute aufgebraucht."),
    ).toBeVisible();
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "Noch 0 von 1 Fragen heute",
    );
  });
});

test.describe.serial("public access mode (READER_ACCESS_MODE=public)", () => {
  let server: InviteE2eServer;

  test.beforeAll(async () => {
    server = await startInviteServer({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: "1",
      READER_GLOBAL_DAILY_LIMIT: "1",
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("anonymous readers load / directly without Sign out, while /access and /source/* stay 200 and operator routes stay 403 off loopback", async ({
    page,
  }) => {
    await page.goto(`${server.baseUrl}/`);
    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByLabel("Your question")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();

    const accessRes = await page.request.get(`${server.baseUrl}/access`, {
      maxRedirects: 0,
    });
    expect(accessRes.status()).toBe(200);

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

  test("active invite session shows Sign out on / in public mode and signing out keeps / open", async ({
    page,
  }) => {
    const invite = await server.issueInvite("Public-mode invite tester");

    await page.goto(`${server.baseUrl}/access`);
    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();

    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/access`);

    await page.goto(`${server.baseUrl}/`);
    await expect(page).toHaveURL(`${server.baseUrl}/`);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();
  });

  test("oversized payloads return 413 before touching the daily cap, and ReaderUsageDay enforces the cap without leaking counts", async ({
    page,
  }) => {
    const oversized = JSON.stringify({ question: "x".repeat(17_000) });
    for (const apiPath of [
      "/api/access",
      "/api/select",
      "/api/ask",
      "/api/ask/follow-up",
    ]) {
      const response = await page.request.post(`${server.baseUrl}${apiPath}`, {
        headers: {
          origin: server.baseUrl,
          "content-type": "application/json",
        },
        data: oversized,
      });
      expect(response.status()).toBe(413);
      const body = (await response.json()) as { error: { code: string } };
      expect(body.error.code).toBe("invalid_request");
    }

    // First valid /ask still succeeds because 413 rejections did not consume the slot.
    await page.goto(`${server.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Housing costs" }),
    ).toBeVisible();
    await expect(page.locator('#ask-notice[role="status"]')).toBeHidden();

    // Second /ask hits the exhausted global daily cap with opaque capacity copy
    // and zero disclosure of global limits or counts, while personal counter
    // only reflects personal allowance.
    await page.goto(`${server.baseUrl}/ask?q=Grid+charges&l=en`);
    const askNotice = page.locator('#ask-notice[role="status"]');
    await expect(askNotice).toContainText(
      "Klarantwort has reached its capacity for now.",
    );
    const askNoticeText = (await askNotice.textContent()) ?? "";
    expect(askNoticeText).not.toMatch(/preview|vorschau|global|\d/i);
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "19 of 20 questions left today",
    );

    // Landing submission also hits 429 and renders calm EN/DE status copy.
    await page.goto(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await page.getByLabel("Your question").fill("Electricity grid charges?");
    await page.getByRole("button", { name: "Ask" }).click();
    const landingStatus = page.getByText(
      "Klarantwort has reached its capacity for now.",
    );
    await expect(landingStatus).toBeVisible();

    await page.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      page.getByText(
        "Klarantwort hat derzeit seine Kapazitätsgrenze erreicht.",
      ),
    ).toBeVisible();

    // /source/* pages remain completely counter-free.
    await page.goto(`${server.baseUrl}/source/step/701888`);
    await expect(page.getByTestId("daily-quota")).toHaveCount(0);

    // Direct API POSTs return 429 rate_limited without disclosing global limits or counts.
    for (const [apiPath, payload] of [
      ["/api/select", { question: "Housing costs?" }],
      ["/api/ask", { question: "Housing costs?" }],
      [
        "/api/ask/follow-up",
        {
          question: "When?",
          language: "en",
          proceedingApiIds: ["339848"],
        },
      ],
    ] as const) {
      const response = await page.request.post(`${server.baseUrl}${apiPath}`, {
        headers: {
          origin: server.baseUrl,
          "content-type": "application/json",
        },
        data: payload,
      });
      expect(response.status()).toBe(429);
      const bodyText = await response.text();
      const body = JSON.parse(bodyText) as { error: { code: string } };
      expect(body.error.code).toBe("rate_limited");
      expect(bodyText).not.toMatch(/preview|vorschau|\d/i);
      for (const [name, value] of Object.entries(response.headers())) {
        expect(`${name}: ${value}`).not.toMatch(
          /limit|remaining|quota|usage|questions.?count/i,
        );
      }
    }
  });
});

test.describe.serial("public mode per-IP / IPv6 /64 throttling", () => {
  let server: InviteE2eServer;

  test.beforeAll(async () => {
    server = await startInviteServer({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: "1",
      READER_GLOBAL_DAILY_LIMIT: "100",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "20",
      READER_PUBLIC_DAILY_LIMIT: "2",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
      READER_TRUSTED_PROXY_MODE: "traefik",
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("spoofed leftmost X-Forwarded-For and CF-Connecting-IP cannot bypass Traefik burst limit, and another IP succeeds", async ({
    page,
  }) => {
    const burstServer = await startInviteServer({
      READER_ACCESS_MODE: "public",
      READER_BOT_VERIFICATION_BYPASS: "1",
      READER_GLOBAL_DAILY_LIMIT: "100",
      READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "2",
      READER_PUBLIC_DAILY_LIMIT: "20",
      READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
      READER_TRUSTED_PROXY_MODE: "traefik",
    });
    try {
      const postSelect = (xff: string, cfIp?: string) =>
        page.request.post(`${burstServer.baseUrl}/api/select`, {
          headers: {
            origin: burstServer.baseUrl,
            "content-type": "application/json",
            "x-forwarded-for": xff,
            ...(cfIp ? { "cf-connecting-ip": cfIp } : {}),
          },
          data: { question: "Housing costs?" },
        });

      // Two requests from the same rightmost IP with changing spoofed leftmost XFF and CF-Connecting-IP.
      // Selection fails with 500 (no embedding key configured in E2E) only AFTER admission.
      const r1 = await postSelect("198.51.100.1, 203.0.113.50", "192.0.2.1");
      expect(r1.status()).not.toBe(429);
      const r2 = await postSelect("198.51.100.2, 203.0.113.50", "192.0.2.2");
      expect(r2.status()).not.toBe(429);

      // Third request from the same rightmost IP hits burst limit with Retry-After and zero global disclosure.
      const r3 = await postSelect("198.51.100.3, 203.0.113.50", "192.0.2.3");
      expect(r3.status()).toBe(429);
      const retryAfter = Number(r3.headers()["retry-after"]);
      expect(retryAfter).toBeGreaterThanOrEqual(1);
      const r3Text = await r3.text();
      const r3Body = JSON.parse(r3Text) as {
        error: { code: string; reason: string };
      };
      expect(r3Body.error.code).toBe("rate_limited");
      expect(r3Body.error.reason).toBe("burst");
      expect(r3Text).not.toMatch(/preview|vorschau|global|\d/i);

      // Different rightmost IP is unaffected.
      const otherIp = await postSelect("198.51.100.1, 203.0.113.51");
      expect(otherIp.status()).not.toBe(429);
    } finally {
      await burstServer.stop();
    }
  });

  test("rotating IPv6 hosts in one /64 share personal daily quota, and /source/* remains unthrottled", async ({
    page,
  }) => {
    const postAsk = (ip: string) =>
      page.request.post(`${server.baseUrl}/api/ask`, {
        headers: {
          origin: server.baseUrl,
          "content-type": "application/json",
          "x-forwarded-for": ip,
        },
        data: { question: "Housing costs?" },
      });

    // Two questions from different hosts in the same /64 consume the personal daily cap of 2.
    const q1 = await postAsk("2001:db8:abcd:12::1");
    expect(q1.status()).not.toBe(429);
    const q2 = await postAsk("2001:db8:abcd:12::beef");
    expect(q2.status()).not.toBe(429);

    // Third question from another host in the same /64 hits personal_daily with zero global disclosure.
    const q3 = await postAsk("2001:db8:abcd:12::cafe");
    expect(q3.status()).toBe(429);
    const q3Text = await q3.text();
    const q3Body = JSON.parse(q3Text) as {
      error: { code: string; reason: string };
    };
    expect(q3Body.error.code).toBe("rate_limited");
    expect(q3Body.error.reason).toBe("personal_daily");
    expect(q3Text).not.toMatch(/preview|vorschau|global|\d/i);

    // /api/select is also blocked once personal daily quota is reached.
    const blockedSelect = await page.request.post(
      `${server.baseUrl}/api/select`,
      {
        headers: {
          origin: server.baseUrl,
          "content-type": "application/json",
          "x-forwarded-for": "2001:db8:abcd:12::99",
        },
        data: { question: "Housing costs?" },
      },
    );
    expect(blockedSelect.status()).toBe(429);
    const selectBody = (await blockedSelect.json()) as {
      error: { code: string; reason: string };
    };
    expect(selectBody.error.code).toBe("rate_limited");
    expect(selectBody.error.reason).toBe("personal_daily");

    // /api/ask/follow-up is also blocked for the same /64 with zero global disclosure.
    const blockedFollowUp = await page.request.post(
      `${server.baseUrl}/api/ask/follow-up`,
      {
        headers: {
          origin: server.baseUrl,
          "content-type": "application/json",
          "x-forwarded-for": "2001:db8:abcd:12::aa",
        },
        data: {
          question: "When?",
          language: "en",
          proceedingApiIds: ["339848"],
        },
      },
    );
    expect(blockedFollowUp.status()).toBe(429);
    const followUpText = await blockedFollowUp.text();
    const followUpBody = JSON.parse(followUpText) as {
      error: { code: string; reason: string };
    };
    expect(followUpBody.error.code).toBe("rate_limited");
    expect(followUpBody.error.reason).toBe("personal_daily");
    expect(followUpText).not.toMatch(/preview|vorschau|global|\d/i);

    // /ask also refuses the capped /64 with the personal daily notice and zero global-limit numbers.
    const blockedAskPage = await page.request.get(
      `${server.baseUrl}/ask?q=Grid+charges&l=en`,
      {
        headers: { "x-forwarded-for": "2001:db8:abcd:12::bb" },
      },
    );
    const askHtml = await blockedAskPage.text();
    expect(askHtml).toContain('id="ask-notice"');
    expect(askHtml).toContain("You have used all of your questions for today.");
    expect(askHtml).not.toMatch(/READER_GLOBAL_DAILY_LIMIT|questionsCount/);

    // Cited /source/* routes remain completely unthrottled for the capped IPv6 /64
    // and for the burst-throttled IPv4 client.
    for (const ip of ["2001:db8:abcd:12::1", "203.0.113.50"]) {
      for (const sourcePath of [
        "/source/step/701888",
        "/source/proceeding/339848",
        "/source/document/291709",
      ]) {
        const response = await page.request.get(
          `${server.baseUrl}${sourcePath}`,
          { headers: { "x-forwarded-for": ip }, maxRedirects: 0 },
        );
        expect(response.status()).toBe(200);
      }
    }
  });

  test("sequential /ask requests release concurrency slots via after() under maxConcurrent=1", async ({
    page,
  }) => {
    const ip = "203.0.113.88";
    const getAsk = () =>
      page.request.get(`${server.baseUrl}/ask?q=Housing+costs&l=en`, {
        headers: { "x-forwarded-for": ip },
      });

    // First two sequential /ask renders must succeed without hitting the
    // concurrency cap (maxConcurrent=1) and without rendering rate-limit copy.
    const first = await getAsk();
    const firstHtml = await first.text();
    expect(firstHtml).not.toContain(
      "You have used all of your questions for today.",
    );
    expect(firstHtml).not.toContain(
      "Klarantwort has reached its capacity for now.",
    );

    const second = await getAsk();
    const secondHtml = await second.text();
    expect(secondHtml).not.toContain(
      "You have used all of your questions for today.",
    );
    expect(secondHtml).not.toContain(
      "Klarantwort has reached its capacity for now.",
    );

    // Third request from the same IP hits the personal daily limit (2).
    const third = await getAsk();
    const thirdHtml = await third.text();
    expect(thirdHtml).toContain('id="ask-notice"');
    expect(thirdHtml).toContain(
      "You have used all of your questions for today.",
    );
  });

  test("burst limit on / keeps typed question intact and offers Retry in EN and DE", async ({
    page,
  }) => {
    await page.goto(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByTestId("daily-quota")).toHaveText(
      "2 of 2 questions left today",
    );

    // Use a mocked 429 burst response on /api/select to deterministically verify
    // calm burst copy, preserved question, and retry button in EN and DE.
    await page.route("**/api/select", (route) =>
      route.fulfill({
        status: 429,
        contentType: "application/json",
        headers: { "Retry-After": "10" },
        body: JSON.stringify({
          error: {
            code: "rate_limited",
            reason: "burst",
            message: "Too fast",
          },
        }),
      }),
    );

    const input = page.getByLabel("Your question");
    await input.fill("Housing costs?");
    await page.getByRole("button", { name: "Ask" }).click();

    await expect(
      page.getByText("You are sending requests too quickly."),
    ).toBeVisible();
    await expect(input).toHaveValue("Housing costs?");
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

    await page.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      page.getByText("Sie senden gerade zu schnell Anfragen."),
    ).toBeVisible();
    await expect(page.getByLabel("Ihre Frage")).toHaveValue("Housing costs?");
    await expect(
      page.getByRole("button", { name: "Erneut versuchen" }),
    ).toBeVisible();
  });
});

test("local auto mode omits the personal daily-questions counter on / and /ask", async ({
  page,
}) => {
  const autoServer = await startInviteServer({
    READER_ACCESS_MODE: "auto",
  });
  try {
    await page.goto(`${autoServer.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(page.getByTestId("daily-quota")).toHaveCount(0);

    await page.goto(`${autoServer.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Housing costs" }),
    ).toBeVisible();
    await expect(page.getByTestId("daily-quota")).toHaveCount(0);
  } finally {
    await autoServer.stop();
  }
});

test("READER_ACCESS_MODE=disabled pauses / and /ask calmly, omits counter, while /access and /source routes stay HTTP 200", async ({
  page,
}) => {
  const pausedServer = await startInviteServer({
    READER_ACCESS_MODE: "disabled",
  });
  try {
    await page.goto(`${pausedServer.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(
      page.getByText("Klarantwort is temporarily paused."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask" })).toBeDisabled();
    await expect(page.getByTestId("daily-quota")).toHaveCount(0);

    await page.goto(`${pausedServer.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "Klarantwort is temporarily paused.",
    );
    await expect(page.getByTestId("daily-quota")).toHaveCount(0);

    const accessPageResponse = await page.goto(
      `${pausedServer.baseUrl}/access`,
    );
    expect(accessPageResponse?.status()).toBe(200);
    await expect(page.locator('#access-error[role="status"]')).toContainText(
      "Klarantwort is temporarily paused.",
    );
    await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();

    const accessApiResponse = await page.request.post(
      `${pausedServer.baseUrl}/api/access`,
      {
        headers: {
          origin: pausedServer.baseUrl,
          "content-type": "application/json",
        },
        data: { code: "a".repeat(43) },
      },
    );
    expect(accessApiResponse.status()).toBe(503);

    for (const [apiPath, payload] of [
      ["/api/select", { question: "Housing costs?" }],
      ["/api/ask", { question: "Housing costs?" }],
      [
        "/api/ask/follow-up",
        {
          question: "When?",
          language: "en",
          proceedingApiIds: ["339848"],
        },
      ],
    ] as const) {
      const apiResponse = await page.request.post(
        `${pausedServer.baseUrl}${apiPath}`,
        {
          headers: {
            origin: pausedServer.baseUrl,
            "content-type": "application/json",
          },
          data: payload,
        },
      );
      expect(apiResponse.status()).toBe(503);
      const body = (await apiResponse.json()) as { error: { code: string } };
      expect(body.error.code).toBe("service_paused");
    }

    const sourceResponse = await page.request.get(
      `${pausedServer.baseUrl}/source/step/701888`,
    );
    expect(sourceResponse.status()).toBe(200);
  } finally {
    await pausedServer.stop();
  }
});
