import { expect, test } from "@playwright/test";

test("Default /ask fixture opens in Simple mode with unified plain-language card, footer sources, and Dig deeper CTA", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/multi");

  // Top segmented mode switcher is visible with Simple active.
  const switcher = page.getByRole("group", { name: "Reading mode" });
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole("link", { name: "Simple" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    switcher.getByRole("link", { name: "Detailed" }),
  ).not.toHaveAttribute("aria-current", "true");

  // Section 01 / 02 split is hidden in Simple mode.
  await expect(page.locator("#proceeding-section")).toHaveCount(0);
  await expect(page.getByText("The proceedings")).toHaveCount(0);
  await expect(page.getByText("What the documents say")).toHaveCount(0);

  const section = page.locator("#answer-section");
  await expect(section).toBeVisible();
  await expect(
    section.getByText(
      "Germany's electricity regulator has proposed reorganizing electricity grid charges from January 1, 2029",
    ),
  ).toBeVisible();

  // Status block and coverage gap note are both visible upfront.
  await expect(section.getByText("Where things stand")).toBeVisible();
  const gapNote = section.locator('[role="note"]');
  await expect(gapNote).toBeVisible();
  await expect(gapNote).toContainText("Note on coverage");
  await expect(gapNote).toContainText("text is not stored");

  // Compact deduplicated footer sources strip with record count and clean URLs (no m param).
  await expect(
    section.getByText("Based on 3 parliamentary records"),
  ).toBeVisible();
  const firstSource = section
    .getByRole("link", { name: "Source: Minor interpellation, p. 1" })
    .first();
  await expect(firstSource).toBeVisible();
  const sourceHref = await firstSource.getAttribute("href");
  expect(sourceHref).toMatch(
    /\/source\/document\/291709\?page=1&step=701888&l=en&q=/,
  );
  expect(sourceHref).not.toContain("m=detailed");

  // Clicking "View proceedings and citations" opens Detailed mode with disclosures intact.
  const digDeeper = section.getByRole("link", {
    name: "View proceedings and citations",
  });
  await expect(digDeeper).toHaveAttribute(
    "href",
    "/ask/fixtures/multi?m=detailed",
  );
  await digDeeper.click();

  await expect(page).toHaveURL(/\/ask\/fixtures\/multi\?m=detailed$/);
  await expect(
    page.getByRole("group", { name: "Reading mode" }).getByRole("link", {
      name: "Detailed",
    }),
  ).toHaveAttribute("aria-current", "true");
  await expect(page.locator("#proceeding-section")).toBeVisible();
  await expect(page.getByText("What the documents say")).toBeVisible();

  // Switching back to Simple returns to the clean URL omitting m.
  await page
    .getByRole("group", { name: "Reading mode" })
    .getByRole("link", { name: "Simple" })
    .click();
  await expect(page).toHaveURL(/\/ask\/fixtures\/multi$/);
  await expect(page.locator("#proceeding-section")).toHaveCount(0);
});

test("All five frozen fixtures render cleanly in Simple mode with disambiguated source chips and honest gap notes", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/supported");
  const supported = page.locator("#answer-section");
  await expect(supported.locator('[role="note"]')).toHaveCount(0);
  await expect(
    supported.getByText("Based on 1 parliamentary record"),
  ).toBeVisible();

  await page.goto("/ask/fixtures/long");
  const longSection = page.locator("#answer-section");
  await expect(longSection.locator('[role="note"]')).toContainText(
    "Reorganization plan for electricity grid charges from 2029",
  );
  const firstBill = longSection.getByRole("link", { name: "Source: Bill (1)" });
  const secondBill = longSection.getByRole("link", {
    name: "Source: Bill (2)",
  });
  await expect(firstBill).toBeVisible();
  await expect(secondBill).toBeVisible();
  expect(await firstBill.getAttribute("href")).not.toBe(
    await secondBill.getAttribute("href"),
  );

  await page.goto("/ask/fixtures/missing");
  await expect(
    page.locator("#answer-section").locator('[role="note"]'),
  ).toBeVisible();

  await page.goto("/ask/fixtures/unprocessed");
  await expect(
    page.locator("#answer-section").locator('[role="note"]'),
  ).toContainText("Linked document text is not yet stored");
});

test("Simple and Detailed mode switching works without client JavaScript hydration", async ({
  page,
}) => {
  await page.route("**/*.js", (route) => route.abort());

  await page.goto("/ask/fixtures/supported");
  const switcher = page.getByRole("group", { name: "Reading mode" });
  const detailedLink = switcher.getByRole("link", { name: "Detailed" });

  const hydrated = await detailedLink.evaluate((el) =>
    Object.keys(el).some((key) => key.startsWith("__react")),
  );
  expect(hydrated).toBe(false);

  await detailedLink.click();
  await expect(page).toHaveURL(/\/ask\/fixtures\/supported\?m=detailed$/);
  await expect(page.locator("#proceeding-section")).toBeVisible();
  await expect(
    page.locator("#answer-section").locator("details"),
  ).toBeVisible();

  await page
    .getByRole("group", { name: "Reading mode" })
    .getByRole("link", { name: "Simple" })
    .click();
  await expect(page).toHaveURL(/\/ask\/fixtures\/supported$/);
  await expect(page.locator("#proceeding-section")).toHaveCount(0);
});

test("Simple mode renders lifecycle states cleanly and hides mode switcher on missing, overlong, and 0-match states", async ({
  page,
}) => {
  await page.goto("/ask/fixtures/multi?state=pending");
  await expect(page.getByRole("group", { name: "Reading mode" })).toBeVisible();
  await expect(
    page
      .locator("#answer-section")
      .locator('[role="status"][aria-busy="true"]'),
  ).toContainText("Preparing your answer");

  // Pending card has clear breathing room above a compact footer pinned to the viewport bottom.
  const pendingBox = await page.locator("#answer-section").boundingBox();
  const footerBox = await page.locator("footer").boundingBox();
  const viewport = page.viewportSize();
  expect(pendingBox).not.toBeNull();
  expect(footerBox).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(
    footerBox!.y - (pendingBox!.y + pendingBox!.height),
  ).toBeGreaterThanOrEqual(40);
  expect(footerBox!.y + footerBox!.height).toBeGreaterThanOrEqual(
    viewport!.height - 2,
  );
  expect(footerBox!.height).toBeLessThanOrEqual(100);

  // Loading skeleton mirrors Simple mode by default and Detailed mode when m=detailed.
  await page.goto("/ask/fixtures/supported?state=loading");
  const simpleSkeleton = page.locator('[data-ask-skeleton="true"]');
  await expect(simpleSkeleton).toHaveAttribute(
    "data-ask-skeleton-mode",
    "simple",
  );
  await expect(simpleSkeleton).not.toContainText("The proceeding");

  await page.goto("/ask/fixtures/supported?m=detailed&state=loading");
  const detailedSkeleton = page.locator('[data-ask-skeleton="true"]');
  await expect(detailedSkeleton).toHaveAttribute(
    "data-ask-skeleton-mode",
    "detailed",
  );
  await expect(detailedSkeleton).toContainText("The proceeding");

  await page.goto("/ask/fixtures/multi?state=retrying");
  await expect(page.getByRole("group", { name: "Reading mode" })).toBeVisible();
  await expect(
    page
      .locator("#answer-section")
      .locator('[role="status"][aria-busy="true"]'),
  ).toContainText("Trying again…");

  await page.goto("/ask/fixtures/multi?state=failed");
  await expect(
    page.locator("#answer-section").locator('[role="alert"]'),
  ).toContainText("The answer could not be generated");
  await expect(
    page
      .locator("#answer-section")
      .getByRole("link", { name: "View proceedings and citations" }),
  ).toHaveAttribute("href", "/ask/fixtures/multi?m=detailed&state=failed");

  // Matched proceedings that all abstain render outcome cards directly while
  // keeping the reading-mode switcher accessible so Detailed mode stays reachable.
  await page.goto("/ask/fixtures/supported?state=abstain-matched");
  const matchedAbstainSwitcher = page.getByRole("group", {
    name: "Reading mode",
  });
  await expect(matchedAbstainSwitcher).toBeVisible();
  await expect(
    page.locator("#answer-section").getByRole("heading", {
      name: "The stored evidence cannot answer this question",
    }),
  ).toBeVisible();
  await matchedAbstainSwitcher.getByRole("link", { name: "Detailed" }).click();
  await expect(page).toHaveURL(
    /\/ask\/fixtures\/supported\?m=detailed&state=abstain-matched$/,
  );
  await expect(page.locator("#proceeding-section")).toBeVisible();

  await page.goto("/ask/fixtures/supported?state=abstain");
  await expect(page.getByRole("group", { name: "Reading mode" })).toHaveCount(
    0,
  );
  await expect(
    page.locator("#answer-section").getByRole("heading", {
      name: "The stored evidence cannot answer this question",
    }),
  ).toBeVisible();

  await page.goto("/ask");
  await expect(page.getByRole("group", { name: "Reading mode" })).toHaveCount(
    0,
  );

  await page.goto(`/ask?q=${"a".repeat(1001)}&l=en`);
  await expect(page.getByRole("group", { name: "Reading mode" })).toHaveCount(
    0,
  );
});
