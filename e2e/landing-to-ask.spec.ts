import { expect, test, type Page } from "@playwright/test";

const DISCLAIMER_KEY = "klarantwort.ai-disclaimer-dismissed";

async function dismissDisclaimerOnLoad(page: Page) {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "1");
  }, DISCLAIMER_KEY);
}

test("submitting a question on the landing page navigates to /ask with the question rendered", async ({
  page,
}) => {
  await dismissDisclaimerOnLoad(page);

  const question = "Which plans aim to lower housing costs?";
  await page.route("**/api/select", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        kind: "resolved",
        proceedingApiIds: ["295843"],
      }),
    });
  });

  await page.goto("/");

  const input = page.getByLabel("Your question");
  await input.fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(page).toHaveURL(
    /\/ask\?q=Which\+plans\+aim\+to\+lower\+housing\+costs%3F&p=295843&l=en$/,
  );
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();
});
