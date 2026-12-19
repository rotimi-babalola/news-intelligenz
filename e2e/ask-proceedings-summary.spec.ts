import { expect, test } from "@playwright/test";

test("Section 01 shows condensed summary collapsed by default and expands matched proceedings inline", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/multi?m=detailed");

  const section = page.locator("#proceeding-section");
  await expect(section).toBeVisible();
  await expect(
    section.getByText(
      "Three parliamentary proceedings touch on electricity grid charges",
    ),
  ).toBeVisible();

  const details = section.locator("details");
  await expect(details).not.toHaveAttribute("open", "");

  const toggle = details.locator("summary");
  await expect(toggle).toContainText("View matched proceedings (3)");

  await toggle.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(toggle).toContainText("Hide matched proceedings (3)");
  await expect(section.locator("article")).toHaveCount(3);

  await toggle.click();
  await expect(details).not.toHaveAttribute("open", "");
  await expect(toggle).toContainText("View matched proceedings (3)");
});

test("Section 01 inline disclosure works without client JavaScript hydration", async ({
  page,
}) => {
  // Block every client script bundle so React never hydrates the page while
  // still allowing Next.js's SSR stream to flush the fixture route shell.
  await page.route("**/*.js", (route) => route.abort());

  await page.goto("/ask/fixtures/multi?m=detailed");

  const section = page.locator("#proceeding-section");
  const details = section.locator("details");
  const toggle = details.locator("summary");

  await expect(details).not.toHaveAttribute("open", "");
  const hydrated = await toggle.evaluate((el) =>
    Object.keys(el).some((key) => key.startsWith("__react")),
  );
  expect(hydrated).toBe(false);

  await toggle.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(section.locator("article").first()).toBeVisible();

  await toggle.click();
  await expect(details).not.toHaveAttribute("open", "");
});

test("summary-pending fixture renders pending status while keeping the disclosure control clickable", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/multi?m=detailed&state=summary-pending");

  const section = page.locator("#proceeding-section");
  const pending = section.locator('[role="status"][aria-busy="true"]');
  await expect(pending).toBeVisible();
  await expect(pending).toContainText(
    "Summarizing how these 3 proceedings relate to your question…",
  );

  const details = section.locator("details");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await expect(section.locator("article")).toHaveCount(3);
});
