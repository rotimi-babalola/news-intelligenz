import { expect, test } from "@playwright/test";

test("Section 02 shows condensed cited summary collapsed by default, gap note on mixed answers, and cited-sources strip on expand", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/multi?m=detailed");

  const section = page.locator("#answer-section");
  await expect(section).toBeVisible();
  await expect(section.getByRole("button", { name: "Collapse" })).toHaveCount(
    0,
  );
  await expect(section.getByRole("button", { name: "Expand" })).toHaveCount(0);

  await expect(
    section.getByText(
      "The Federal Network Agency's AgNes draft resolution proposes reorganizing electricity grid charges from January 1, 2029",
    ),
  ).toBeVisible();

  // Inline citation links carry active source-context query parameters.
  const leadCite = section
    .getByRole("link", { name: "Source: Minor interpellation, p. 1" })
    .first();
  await expect(leadCite).toHaveAttribute(
    "href",
    /\/source\/document\/291709\?page=1&step=701888&l=en&q=.*&m=detailed/,
  );

  // Partial/mixed answer shows the condensed gap note upfront.
  const gapNote = section.locator('[role="note"]');
  await expect(gapNote).toBeVisible();
  await expect(gapNote).toContainText("Note on coverage");
  await expect(gapNote).toContainText("text is not stored");
  await expect(gapNote).toContainText("Not stated in the stored records");

  // Breakdown disclosure defaults collapsed with plural copy.
  const details = section.locator("details");
  await expect(details).not.toHaveAttribute("open", "");
  const toggle = details.locator("summary");
  await expect(toggle).toContainText(
    "View cited breakdown across 3 proceedings",
  );

  await toggle.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(toggle).toContainText(
    "Hide cited breakdown across 3 proceedings",
  );

  // Expanded panel displays the deduplicated cited-sources strip above the claim cards.
  await expect(details.getByText("Cited sources")).toBeVisible();
  await expect(details.locator("article")).toHaveCount(3);
  await expect(details.getByText("What remains unknown").first()).toBeVisible();

  await toggle.click();
  await expect(details).not.toHaveAttribute("open", "");
  await expect(page.locator("#follow-up")).toHaveCount(0);
});

test("Single-proceeding supported fixture uses singular disclosure copy with no gap note", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/supported?m=detailed");

  const section = page.locator("#answer-section");
  await expect(section.locator('[role="note"]')).toHaveCount(0);

  const details = section.locator("details");
  await expect(details).not.toHaveAttribute("open", "");
  const toggle = details.locator("summary");
  await expect(toggle).toContainText("View cited breakdown and sources");

  await toggle.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(toggle).toContainText("Hide cited breakdown and sources");
  await expect(details.getByText("Cited sources")).toBeVisible();
  await expect(details.locator("article")).toHaveCount(1);
});

test("Unprocessed and long fixtures render condensed summaries with upfront gap notes", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/unprocessed?m=detailed");
  const unprocessedSection = page.locator("#answer-section");
  await expect(unprocessedSection.locator('[role="note"]')).toContainText(
    "Linked document text is not yet stored",
  );

  await page.goto("/ask/fixtures/long?m=detailed");
  const longSection = page.locator("#answer-section");
  await expect(longSection.locator('[role="note"]')).toContainText(
    "Reorganization plan for electricity grid charges from 2029",
  );
  const longDetails = longSection.locator("details");
  await expect(longDetails.locator("summary")).toContainText(
    "View cited breakdown and sources",
  );
  await longDetails.locator("summary").click();
  await expect(longDetails).toHaveAttribute("open", "");
  const firstBill = longDetails.getByRole("link", { name: "Source: Bill (1)" });
  const secondBill = longDetails.getByRole("link", {
    name: "Source: Bill (2)",
  });
  await expect(firstBill).toBeVisible();
  await expect(secondBill).toBeVisible();
  const firstHref = await firstBill.getAttribute("href");
  const secondHref = await secondBill.getAttribute("href");
  expect(firstHref).toBeTruthy();
  expect(secondHref).toBeTruthy();
  expect(firstHref).not.toBe(secondHref);
});

test("Section 02 inline disclosure works without client JavaScript hydration", async ({
  page,
}) => {
  await page.route("**/*.js", (route) => route.abort());

  await page.goto("/ask/fixtures/missing?m=detailed");

  const section = page.locator("#answer-section");
  const details = section.locator("details");
  const toggle = details.locator("summary");

  await expect(details).not.toHaveAttribute("open", "");
  await expect(section.locator('[role="note"]')).toBeVisible();

  await toggle.click();
  await expect(details).toHaveAttribute("open", "");
  await expect(details.getByText("Cited sources")).toBeVisible();
  await expect(details.locator("article")).toHaveCount(1);
});

test("Abstain state renders the outcome card directly with no condensed summary or disclosure toggle", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/supported?m=detailed&state=abstain");

  const section = page.locator("#answer-section");
  await expect(section).toBeVisible();
  await expect(section.locator("details")).toHaveCount(0);
  await expect(
    section.getByRole("heading", {
      name: "The stored evidence cannot answer this question",
    }),
  ).toBeVisible();
  await expect(page.locator("#follow-up")).toHaveCount(0);
  const askAnotherLink = section.getByRole("link", {
    name: "Ask another question",
  });
  await expect(askAnotherLink).toHaveAttribute("href", "/");

  // Seed a saved landing draft and verify "Ask another question" clears it via HomeLink.
  await page.evaluate(() => {
    window.sessionStorage.setItem(
      "klarantwort:landing-draft",
      "Stale abstained question",
    );
  });
  await askAnotherLink.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your question")).toHaveValue("");
});

test("Follow-up section stays hidden on /ask missing and overlong query states by default", async ({
  page,
}) => {
  await page.goto("/ask");
  await expect(page.locator("#ask-notice")).toBeVisible();
  await expect(page.locator("#follow-up")).toHaveCount(0);

  await page.goto(`/ask?q=${"a".repeat(1001)}&l=en`);
  await expect(page.locator("#question-heading")).toBeVisible();
  await expect(page.locator("#follow-up")).toHaveCount(0);
});
