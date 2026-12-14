import { expect, test } from "@playwright/test";
import { startInviteServer, type InviteE2eServer } from "./invite-server";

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

  test("reaching an invite's daily limit renders a calm localized notice on /ask with zero model spend", async ({
    page,
  }) => {
    const invite = await server.issueInvite("One-question tester", 1);

    await page.goto(`${server.baseUrl}/access`);
    await page.getByLabel("Invite code", { exact: true }).fill(invite.token);
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(`${server.baseUrl}/`);

    // First question consumes the single daily slot.
    await page.goto(`${server.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Housing costs" }),
    ).toBeVisible();

    // Second question is refused cleanly with the localized limit-reached notice on /ask.
    await page.goto(`${server.baseUrl}/ask?q=Grid+charges&l=en`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Grid charges" }),
    ).toBeVisible();
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "This preview has reached its question limit for now.",
    );

    // Submitting on / also refuses before any embedding call and shows calm EN/DE status copy.
    await page.goto(`${server.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await page.getByLabel("Your question").fill("Electricity grid charges?");
    await page.getByRole("button", { name: "Ask" }).click();
    await expect(
      page.getByText("You have reached the preview question limit for now."),
    ).toBeVisible();

    await page.getByRole("button", { name: "DE", exact: true }).click();
    await expect(
      page.getByText(
        "Das Fragenlimit für diese Vorschau ist vorerst erreicht.",
      ),
    ).toBeVisible();
  });
});

test("READER_ACCESS_MODE=disabled pauses / and /ask calmly while /source routes stay HTTP 200", async ({
  page,
}) => {
  const pausedServer = await startInviteServer({
    READER_ACCESS_MODE: "disabled",
  });
  try {
    await page.goto(`${pausedServer.baseUrl}/`);
    await page.getByRole("button", { name: "Understood" }).click();
    await expect(
      page.getByText("Klarantwort is temporarily paused for this preview."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask" })).toBeDisabled();

    await page.goto(`${pausedServer.baseUrl}/ask?q=Housing+costs&l=en`);
    await expect(page.locator('#ask-notice[role="status"]')).toContainText(
      "Klarantwort is temporarily paused for this preview.",
    );

    await page.goto(`${pausedServer.baseUrl}/access`);
    await expect(page.locator('#access-error[role="status"]')).toContainText(
      "Klarantwort is temporarily paused for this preview.",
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

    const apiResponse = await page.request.post(
      `${pausedServer.baseUrl}/api/select`,
      {
        headers: {
          origin: pausedServer.baseUrl,
          "content-type": "application/json",
        },
        data: { question: "Housing costs?" },
      },
    );
    expect(apiResponse.status()).toBe(503);

    const sourceResponse = await page.request.get(
      `${pausedServer.baseUrl}/source/step/701888`,
    );
    expect(sourceResponse.status()).toBe(200);
  } finally {
    await pausedServer.stop();
  }
});
