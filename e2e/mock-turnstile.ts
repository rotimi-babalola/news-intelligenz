import { createServer, type Server } from "node:http";
import type { Page } from "@playwright/test";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants";
import { TURNSTILE_EXPECTED_ACTION } from "../src/reader/bot-verification";

type MockSiteverifyCall = {
  secret: string;
  response: string;
  remoteip: string | null;
};

type SiteverifyOverride = {
  status?: number;
  body: Record<string, unknown>;
} | null;

export type MockSiteverifyServer = {
  url: string;
  calls: MockSiteverifyCall[];
  setOverrideResponse: (override: SiteverifyOverride) => void;
  resetCalls: () => void;
  close: () => Promise<void>;
};

async function readBody(req: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function serverPort(server: Server): number {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Could not determine mock server port");
  }
  return address.port;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

export async function startMockSiteverifyServer({
  expectedHostname = "127.0.0.1",
  expectedSecret,
}: {
  expectedHostname?: string;
  expectedSecret?: string;
} = {}): Promise<MockSiteverifyServer> {
  const calls: MockSiteverifyCall[] = [];
  let override: SiteverifyOverride = null;

  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const params = new URLSearchParams(raw);
    const secret = params.get("secret") ?? "";
    const responseToken = params.get("response") ?? "";
    const remoteip = params.get("remoteip");
    calls.push({ secret, response: responseToken, remoteip });

    if (override) {
      res.writeHead(override.status ?? 200, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify(override.body));
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    if (expectedSecret && secret !== expectedSecret) {
      res.end(
        JSON.stringify({
          success: false,
          "error-codes": ["invalid-input-secret"],
        }),
      );
      return;
    }
    if (responseToken.startsWith("mock-valid-")) {
      res.end(
        JSON.stringify({
          success: true,
          action: TURNSTILE_EXPECTED_ACTION,
          hostname: expectedHostname,
        }),
      );
      return;
    }
    res.end(
      JSON.stringify({
        success: false,
        "error-codes": ["invalid-input-response"],
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${serverPort(server)}/siteverify`,
    calls,
    setOverrideResponse(next) {
      override = next;
    },
    resetCalls() {
      calls.length = 0;
    },
    close: () => closeServer(server),
  };
}

export type MockEmbeddingServer = {
  baseUrl: string;
  getCallCount: () => number;
  resetCalls: () => void;
  close: () => Promise<void>;
};

export async function startMockEmbeddingServer(): Promise<MockEmbeddingServer> {
  let calls = 0;
  const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
    i === 0 ? 1 : 0,
  );

  const server = createServer(async (req, res) => {
    calls += 1;
    const raw = await readBody(req);
    let model = "text-embedding-3-small";
    let count = 1;
    try {
      const parsed = JSON.parse(raw) as {
        model?: string;
        input?: string | string[];
      };
      if (parsed.model) model = parsed.model;
      if (Array.isArray(parsed.input)) count = parsed.input.length;
    } catch {
      // Ignore malformed body and return one embedding.
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        model,
        data: Array.from({ length: count }, (_, index) => ({
          object: "embedding",
          index,
          embedding: vector,
        })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${serverPort(server)}`,
    getCallCount: () => calls,
    resetCalls() {
      calls = 0;
    },
    close: () => closeServer(server),
  };
}

type TurnstileStubMode =
  "auto-pass" | "fail-then-pass" | "manual" | "interactive";

function buildStubScript(mode: TurnstileStubMode): string {
  return `(() => {
  const mode = ${JSON.stringify(mode)};
  const state = window.__mockTurnstile || {
    renderCount: 0,
    resetCount: 0,
    removeCount: 0,
    lastOptions: null,
    errorOnReset: false,
    triggerExpire: () => {},
    triggerError: () => {},
    triggerBeforeInteractive: () => {},
  };
  let seq = 0;
  let active = null;
  let emitCount = 0;

  function clearContainer(container) {
    if (!container) return;
    while (container.firstChild) container.removeChild(container.firstChild);
  }

  function nextToken() {
    emitCount += 1;
    if (mode === "fail-then-pass" && emitCount === 1) {
      return "mock-bad-" + emitCount;
    }
    return "mock-valid-" + emitCount;
  }

  function renderInteractiveButton(entry) {
    clearContainer(entry.container);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("data-mock-turnstile-btn", "true");
    btn.textContent = "Verify browser";
    btn.style.minHeight = "44px";
    btn.style.padding = "0 16px";
    btn.addEventListener("click", () => {
      if (!entry.removed) entry.options.callback(nextToken());
    });
    entry.container.appendChild(btn);
  }

  function runChallenge(entry, isReset) {
    if (!entry || entry.removed) return;
    clearContainer(entry.container);
    if (isReset && state.errorOnReset) {
      setTimeout(() => {
        if (!entry.removed && typeof entry.options["error-callback"] === "function") {
          entry.options["error-callback"]();
        }
      }, 0);
      return;
    }
    if (mode === "manual") {
      if (isReset) {
        setTimeout(() => {
          if (!entry.removed) entry.options.callback(nextToken());
        }, 0);
      }
      return;
    }
    if (mode === "interactive") {
      renderInteractiveButton(entry);
      if (typeof entry.options["before-interactive-callback"] === "function") {
        setTimeout(() => {
          if (!entry.removed) entry.options["before-interactive-callback"]();
        }, 0);
      }
      return;
    }
    setTimeout(() => {
      if (!entry.removed) entry.options.callback(nextToken());
    }, 0);
  }

  state.triggerExpire = () => {
    if (active && !active.removed && typeof active.options["expired-callback"] === "function") {
      active.options["expired-callback"]();
    }
  };
  state.triggerError = () => {
    if (active && !active.removed && typeof active.options["error-callback"] === "function") {
      active.options["error-callback"]();
    }
  };
  state.triggerBeforeInteractive = () => {
    if (active && !active.removed) {
      renderInteractiveButton(active);
      if (typeof active.options["before-interactive-callback"] === "function") {
        active.options["before-interactive-callback"]();
      }
    }
  };
  window.__mockTurnstile = state;

  window.turnstile = {
    render(container, options) {
      seq += 1;
      const id = "mock-widget-" + seq;
      const entry = { id, container, options, removed: false };
      active = entry;
      state.renderCount += 1;
      state.lastOptions = {
        sitekey: options.sitekey,
        action: options.action,
        theme: options.theme,
        language: options.language,
        appearance: options.appearance,
        size: options.size,
      };
      runChallenge(entry, false);
      return id;
    },
    reset(id) {
      state.resetCount += 1;
      if (active && active.id === id && !active.removed) {
        runChallenge(active, true);
      }
    },
    remove(id) {
      state.removeCount += 1;
      if (active && active.id === id) {
        active.removed = true;
        clearContainer(active.container);
        active = null;
      }
    },
  };
})();`;
}

export async function installTurnstileWidgetStub(
  page: Page,
  { mode = "auto-pass" }: { mode?: TurnstileStubMode } = {},
): Promise<void> {
  const body = buildStubScript(mode);
  await page.route(
    "https://challenges.cloudflare.com/turnstile/v0/api.js*",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body,
      }),
  );
}
