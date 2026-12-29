import { expect, test, type Page } from "@playwright/test";

const DISCLAIMER_KEY = "klarantwort.ai-disclaimer-dismissed";

async function dismissDisclaimerOnLoad(page: Page) {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "1");
  }, DISCLAIMER_KEY);
}

async function stubSelect(page: Page, proceedingApiIds = ["295843"]) {
  await page.route("**/api/select", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        kind: "resolved",
        proceedingApiIds,
      }),
    });
  });
}

async function holdNextAskRsc(page: Page): Promise<() => void> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let intercepted = false;
  await page.route("**/ask?*", async (route) => {
    const request = route.request();
    const headers = request.headers();
    const isPrefetch = Boolean(
      headers["next-router-prefetch"] ||
      headers["next-router-segment-prefetch"],
    );
    const isNavigationRsc =
      headers["rsc"] === "1" &&
      !isPrefetch &&
      new URL(request.url()).searchParams.has("q");
    if (isNavigationRsc && !intercepted) {
      intercepted = true;
      await held;
    }
    await route.continue();
  });
  return release;
}

async function gotoLandingWithAskPrefetch(page: Page) {
  const askPrefetch = page.waitForResponse((response) => {
    const request = response.request();
    const headers = request.headers();
    return (
      new URL(response.url()).pathname === "/ask" &&
      headers["next-router-prefetch"] === "1" &&
      !headers["next-router-segment-prefetch"]
    );
  });
  await page.goto("/");
  await (await askPrefetch).finished();
}

test("submitting a question on the landing page navigates immediately to /ask's skeleton without re-enabling Ask", async ({
  page,
}) => {
  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);
  const releaseAsk = await holdNextAskRsc(page);

  const question = "Which plans aim to lower housing costs?";
  await gotoLandingWithAskPrefetch(page);

  // Watch the Ask submit button on / to confirm it never re-enables after click.
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    const states: boolean[] = [];
    if (button) {
      const observer = new MutationObserver(() => {
        states.push(button.disabled);
      });
      observer.observe(button, {
        attributes: true,
        attributeFilter: ["disabled"],
      });
      (
        window as unknown as { __submitDisabledHistory?: boolean[] }
      ).__submitDisabledHistory = states;
    }
  });

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(page).toHaveURL(
    /\/ask\?q=Which\+plans\+aim\+to\+lower\+housing\+costs%3F&p=295843&l=en$/,
  );

  const heading = page.getByRole("heading", { level: 1, name: question });
  await expect(heading).toBeVisible();

  const skeleton = page.locator('[data-ask-skeleton="true"]');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("role", "status");
  await expect(skeleton).toHaveAttribute("aria-busy", "true");

  const disabledHistory = await page.evaluate(
    () =>
      (window as unknown as { __submitDisabledHistory?: boolean[] })
        .__submitDisabledHistory ?? [],
  );
  expect(disabledHistory).not.toContain(false);

  const loadingBox = await heading.boundingBox();
  expect(loadingBox).not.toBeNull();

  releaseAsk();
  await expect(skeleton).toBeHidden();
  await expect(heading).toBeVisible();

  const resolvedBox = await heading.boundingBox();
  expect(resolvedBox).not.toBeNull();
  expect(Math.abs((resolvedBox?.y ?? 0) - (loadingBox?.y ?? 0))).toBeLessThan(
    2,
  );
  expect(Math.abs((resolvedBox?.x ?? 0) - (loadingBox?.x ?? 0))).toBeLessThan(
    2,
  );
});

test("German landing submission renders the German /ask skeleton while loading", async ({
  page,
}) => {
  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);
  const releaseAsk = await holdNextAskRsc(page);

  const question = "Welche Vorhaben sollen die Baukosten für Wohnungen senken?";
  await gotoLandingWithAskPrefetch(page);
  await page.getByRole("button", { name: "DE", exact: true }).click();
  await page.getByLabel("Ihre Frage").fill(question);
  await page.getByRole("button", { name: "Fragen" }).click();

  await expect(page).toHaveURL(/\/ask\?.*l=de$/);
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();
  const skeleton = page.locator('[data-ask-skeleton="true"]');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("data-ask-skeleton-mode", "simple");
  await expect(skeleton).toContainText(
    "Parlamentarische Vorgänge zu Ihrer Frage werden geladen…",
  );
  await expect(skeleton).not.toContainText("01 / DER VORGANG");

  releaseAsk();
  await expect(skeleton).toBeHidden();
});

test("cold /ask link resolves directly without visiting the landing page", async ({
  page,
}) => {
  const question = "Which plans aim to lower housing costs?";

  await page.goto(`/ask?q=${encodeURIComponent(question)}&p=295843&l=en`);
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();
  await expect(
    page.getByText("The question search is unavailable right now. Try again."),
  ).toBeVisible();
  await expect(page.locator('[data-ask-skeleton="true"]')).toBeHidden();
});

test("cold /ask link streams valid HTML with question and navigation links when JavaScript is disabled", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const question = "Which plans aim to lower housing costs?";

  const response = await page.goto(
    `/ask?q=${encodeURIComponent(question)}&p=295843&l=en`,
    {
      waitUntil: "domcontentloaded",
    },
  );
  expect(response?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Ask another question" }),
  ).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "Klarantwort" })).toHaveAttribute(
    "href",
    "/",
  );
  await expect(
    page.getByRole("link", { name: "DE", exact: true }),
  ).toHaveAttribute("href", /\/ask\?.*l=de/);
  // When selection settles before React flushes the initial SSR shell (e.g.
  // without embedding keys), the resolved notice renders directly; if it
  // streams after the first flush, the Suspense fallback stays visible without
  // JS while the resolved notice is still attached in the streamed HTML.
  const notice = page.getByText(
    "The question search is unavailable right now. Try again.",
  );
  await expect(notice).toBeAttached();
  await expect(
    notice
      .or(page.locator('[data-ask-skeleton="true"]'))
      .filter({ visible: true }),
  ).toBeVisible();

  await context.close();
});

test("dev loading fixture renders a static skeleton under prefers-reduced-motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/ask/fixtures/supported?state=loading");

  const skeleton = page.locator('[data-ask-skeleton="true"]');
  await expect(skeleton).toBeVisible();

  const animationName = await skeleton
    .locator("div")
    .filter({ hasText: /^$/ })
    .first()
    .evaluate((element) => getComputedStyle(element).animationName);
  expect(animationName).toBe("none");
});

test("shared-element ViewTransition fires on landing-to-/ask, ignores language toggles, and lands focus on the question heading", async ({
  page,
}) => {
  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);

  await page.addInitScript(() => {
    const tracker = {
      calls: 0,
      observedNames: [] as string[],
      observedClasses: [] as string[],
    };
    (window as unknown as { __vtTracker?: typeof tracker }).__vtTracker =
      tracker;

    const native = document.startViewTransition?.bind(document);
    if (!native) return;
    document.startViewTransition = ((
      ...args: Parameters<Document["startViewTransition"]>
    ) => {
      tracker.calls += 1;
      for (const el of document.querySelectorAll<HTMLElement>("*")) {
        const style = getComputedStyle(el);
        const name = style.viewTransitionName;
        if (name && name !== "none" && name !== "root") {
          tracker.observedNames.push(name);
          const vtClass = (
            style as CSSStyleDeclaration & { viewTransitionClass?: string }
          ).viewTransitionClass;
          if (vtClass && vtClass !== "none") {
            tracker.observedClasses.push(vtClass);
          }
        }
      }
      return native(...args);
    }) as Document["startViewTransition"];
  });

  const releaseAsk = await holdNextAskRsc(page);
  const question = "Which plans aim to lower housing costs?";

  await gotoLandingWithAskPrefetch(page);
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  const heading = page.getByRole("heading", { level: 1, name: question });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();

  const tracker = await page.evaluate(
    () =>
      (
        window as unknown as {
          __vtTracker?: {
            calls: number;
            observedNames: string[];
            observedClasses: string[];
          };
        }
      ).__vtTracker,
  );
  expect(tracker?.calls).toBeGreaterThanOrEqual(1);
  expect(tracker?.observedNames).toContain("ask-question");
  expect(tracker?.observedClasses).toContain("question-morph");

  releaseAsk();
  await expect(page.locator('[data-ask-skeleton="true"]')).toBeHidden();
  await expect(heading).toBeFocused();

  // Switching answer language within /ask updates content without firing a
  // spurious shared-element question morph and shows the new locale's copy.
  const callsBeforeSwitch = await page.evaluate(
    () =>
      (window as unknown as { __vtTracker?: { calls: number } }).__vtTracker
        ?.calls ?? 0,
  );
  await page.getByRole("link", { name: "DE", exact: true }).click();
  await expect(page).toHaveURL(/l=de/);
  await expect(page.getByText("Deutsche Antwort")).toBeVisible();
  const callsAfterSwitch = await page.evaluate(
    () =>
      (window as unknown as { __vtTracker?: { calls: number } }).__vtTracker
        ?.calls ?? 0,
  );
  expect(callsAfterSwitch).toBe(callsBeforeSwitch);
});

test("/ask respects hash navigation, active reader focus, and lands focus sensibly when no question is provided", async ({
  page,
}) => {
  await page.goto("/ask");
  const notice = page.locator("#ask-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toBeFocused();

  await page.goto(
    "/ask?q=Which+plans+aim+to+lower+housing+costs%3F&l=en#answer-section",
  );
  await expect(page.locator("#question-heading")).toBeVisible();
  await expect(page.locator("#question-heading")).not.toBeFocused();

  // Focusing another control on /ask is preserved rather than stolen back.
  const copyButton = page.getByRole("button", { name: "Copy question link" });
  await copyButton.focus();
  await expect(copyButton).toBeFocused();
  await expect(page.locator("#question-heading")).not.toBeFocused();
});

test("prefers-reduced-motion swaps instantly with zero view-transition duration and no errors", async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));

  await page.emulateMedia({ reducedMotion: "reduce" });
  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);

  const question = "Which plans aim to lower housing costs?";
  await page.goto("/");
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  const heading = page.getByRole("heading", { level: 1, name: question });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();

  const reducedMotionApplied = await page.evaluate(() => {
    const matches = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const hasZeroRule = [...document.styleSheets].some((sheet) => {
      try {
        return [...sheet.cssRules].some(
          (rule) =>
            rule.cssText.includes("prefers-reduced-motion") &&
            rule.cssText.includes("::view-transition-group(*)") &&
            rule.cssText.includes("animation-duration: 0s"),
        );
      } catch {
        return false;
      }
    });
    return matches && hasZeroRule;
  });
  expect(reducedMotionApplied).toBe(true);
  expect(pageErrors).toEqual([]);
});

test("browsers without the View Transitions API render /ask without errors", async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);
  await page.addInitScript(() => {
    Object.defineProperty(Document.prototype, "startViewTransition", {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  const question = "Which plans aim to lower housing costs?";
  await page.goto("/");
  expect(await page.evaluate(() => typeof document.startViewTransition)).toBe(
    "undefined",
  );

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  const heading = page.getByRole("heading", { level: 1, name: question });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("browser Back restores the landing page with the submitted question intact, even after reloading /ask", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);

  const question = "Which plans aim to lower housing costs?";
  await page.goto("/");
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();

  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();

  // Direct client-side browser Back restores the question in idle state.
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your question")).toHaveValue(question);
  await expect(page.getByRole("button", { name: "Ask" })).toBeEnabled();

  // Re-submit, reload /ask to clear in-memory JS state, then press Back again.
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your question")).toHaveValue(question);
  await expect(page.getByRole("button", { name: "Ask" })).toBeEnabled();
  expect(consoleErrors).toEqual([]);
});

test("explicit Ask another question and Klarantwort home links clear the saved landing draft", async ({
  page,
}) => {
  await dismissDisclaimerOnLoad(page);
  await stubSelect(page);

  const question = "Which plans aim to lower housing costs?";
  await page.goto("/");
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Ask another question" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your question")).toHaveValue("");

  // Repeat and return via the Klarantwort brand wordmark.
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: question }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Klarantwort" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel("Your question")).toHaveValue("");
});
