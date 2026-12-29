import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { handleAskPost } from "../app/api/ask/handler.js";
import { POST } from "../app/api/ask/route.js";
import { authorizeReaderSession } from "../src/reader/access.js";
import { createPublicClientLimiter } from "../src/reader/public-limiter.js";
import { answerProceedings } from "../src/reader/ask.js";
import { makeDossier } from "./dossier-fixture.js";
import { streamedRequest, withEnv } from "./reader-test-helpers.js";

const request = (
  origin: string,
  body: unknown = {},
  contentType = "application/json",
) =>
  new Request("http://localhost:3000/api/ask", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin,
      "content-type": contentType,
    },
    body: JSON.stringify(body),
  });

const code = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

test("ask rejects foreign origins and non-JSON requests before generation", async () => {
  const foreign = await POST(
    request("https://example.org", { question: "Housing costs?" }),
  );
  assert.equal(foreign.status, 403);
  assert.equal(await code(foreign), "forbidden");

  const wrongType = await POST(
    request("http://localhost:3000", { question: "Housing?" }, "text/plain"),
  );
  assert.equal(wrongType.status, 403);
  assert.equal(await code(wrongType), "forbidden");
});

test("ask rejects a question over 1,000 characters", async () => {
  const response = await POST(
    request("http://localhost:3000", { question: "a".repeat(1001) }),
  );
  assert.equal(response.status, 400);
  assert.equal(await code(response), "invalid_request");
});

test("ask rejects more than three proceeding ids", async () => {
  const response = await POST(
    request("http://localhost:3000", {
      question: "Housing?",
      proceedingApiIds: ["1", "2", "3", "4"],
    }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: "invalid_request",
      message: "Choose at most 3 proceedings.",
    },
  });
});

test("ask reports a malformed proceeding id without the cap message", async () => {
  const response = await POST(
    request("http://localhost:3000", {
      question: "Housing?",
      proceedingApiIds: ["abc"],
    }),
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: {
      code: "invalid_request",
      message: "Enter a question of up to 1,000 characters.",
    },
  });
});

for (const { name, url, message } of [
  {
    name: "missing",
    url: undefined,
    message: "DATABASE_URL is required",
  },
  {
    name: "malformed",
    url: "invalid",
    message: "DATABASE_URL must be a valid PostgreSQL URL",
  },
]) {
  test(`ask returns a typed error for ${name} database configuration`, async (t) => {
    const previousUrl = process.env.DATABASE_URL;
    t.after(() => {
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    });
    if (url === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = url;

    const response = await POST(
      request("http://localhost:3000", { question: "Housing costs?" }),
    );
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
      error: { code: "generation_failed", message },
    });
  });
}

test("ask exposes condensed summary and citedSources additively without breaking existing API fields", async () => {
  let disconnected = false;
  const fakeClient = {
    $disconnect: async () => {
      disconnected = true;
    },
  } as unknown as PrismaClient;

  const response = await handleAskPost(
    request("http://localhost:3000", {
      question: "How should electricity grid charges be reorganised from 2029?",
      language: "en",
    }),
    {
      database: () => fakeClient,
      authorize: async () => ({ status: "allowed", inviteId: null }),
      selectForAnswer: async () => ({
        kind: "selected",
        matched: 1,
        dossiers: [makeDossier("339848", { type: "Kleine Anfrage" })],
      }),
      answerProceedings: (client, params) =>
        answerProceedings(client, params, {
          generateBrief: async ({ dossier }) => ({
            proceedingApiId: dossier.apiId,
            question: params.question,
            language: params.language,
            answerConfidence: "supported",
            retrievalRelevance: 0.9,
            missing: [],
            claims: {
              answer: [
                {
                  text: "Draft proposes new grid charges from 2029.",
                  quote: "Draft proposes new grid charges from 2029.",
                  citation: {
                    kind: "page",
                    stepId: "701888",
                    referenceId: "291709",
                    page: 1,
                    url: "/source/document/291709?page=1&step=701888",
                  },
                },
              ],
              matter: [],
              stage: [],
              steps: [],
              documents: [],
              unresolved: [],
            },
            qualification: null,
          }),
          generateSummary: async ({ sections }) => {
            const firstId = sections[0]?.claims[0]?.id;
            return firstId
              ? {
                  lead: {
                    text: "A draft proposes reorganising electricity grid charges from 2029.",
                    claimIds: [firstId],
                  },
                  points: [
                    {
                      text: "The reform is proposed to take effect from 2029.",
                      claimIds: [firstId],
                    },
                  ],
                }
              : null;
          },
        }),
    },
  );

  assert.equal(response.status, 200);
  assert.equal(disconnected, true);
  const payload = (await response.json()) as {
    kind: string;
    answer: {
      status: string;
      sections: unknown[];
      summary?: { lead: string; points: unknown[] };
      citedSources?: { kind: string; url: string }[];
    };
  };
  assert.equal(payload.kind, "answer");
  assert.equal(payload.answer.status, "supported");
  assert.equal(payload.answer.sections.length, 1);
  assert.equal(
    payload.answer.summary?.lead,
    "A draft proposes reorganising electricity grid charges from 2029.",
  );
  assert.equal(payload.answer.summary?.points.length, 1);
  assert.equal(payload.answer.citedSources?.length, 1);
});

test("ask supports mode='simple' additively and rejects unknown mode values", async () => {
  const invalid = await POST(
    request("http://localhost:3000", {
      question: "Housing costs?",
      mode: "compact",
    }),
  );
  assert.equal(invalid.status, 400);
  const invalidPayload = (await invalid.json()) as {
    error: { code: string; message: string };
  };
  assert.equal(invalidPayload.error.code, "invalid_request");
  assert.match(invalidPayload.error.message, /simple.*detailed/i);
  assert.doesNotMatch(invalidPayload.error.message, /1,000 characters/i);

  const fakeClient = {
    $disconnect: async () => {},
  } as unknown as PrismaClient;

  let receivedMode: string | undefined;
  const response = await handleAskPost(
    request("http://localhost:3000", {
      question: "How should electricity grid charges be reorganised from 2029?",
      language: "en",
      mode: "simple",
    }),
    {
      database: () => fakeClient,
      authorize: async () => ({ status: "allowed", inviteId: null }),
      selectForAnswer: async () => ({
        kind: "selected",
        matched: 1,
        dossiers: [makeDossier("339848", { type: "Kleine Anfrage" })],
      }),
      answerProceedings: (client, params) => {
        receivedMode = params.summaryMode;
        return answerProceedings(client, params, {
          generateBrief: async ({ dossier }) => ({
            proceedingApiId: dossier.apiId,
            question: params.question,
            language: params.language,
            answerConfidence: "supported",
            retrievalRelevance: 0.9,
            missing: [],
            claims: {
              answer: [
                {
                  text: "Draft proposes new grid charges from 2029.",
                  quote: "Draft proposes new grid charges from 2029.",
                  citation: {
                    kind: "page",
                    stepId: "701888",
                    referenceId: "291709",
                    page: 1,
                    url: "/source/document/291709?page=1&step=701888",
                  },
                },
              ],
              matter: [],
              stage: [],
              steps: [],
              documents: [],
              unresolved: [],
            },
            qualification: null,
          }),
          generateSummary: async () => {
            throw new Error(
              "detailed answer summary must not run in simple mode",
            );
          },
          generateSimple: async ({ sections }) => {
            const firstId = sections[0]?.claims[0]?.id;
            return firstId
              ? {
                  lead: {
                    text: "Regulators proposed reorganising electricity grid charges from 2029.",
                    claimIds: [firstId],
                  },
                  points: [
                    {
                      text: "Changes are planned to start in 2029.",
                      claimIds: [firstId],
                    },
                  ],
                }
              : null;
          },
        });
      },
    },
  );

  assert.equal(response.status, 200);
  assert.equal(receivedMode, "simple");
  const payload = (await response.json()) as {
    kind: string;
    answer: {
      summary?: unknown;
      simpleSummary?: {
        lead: string;
        points: unknown[];
        statusLine: string;
        sources: unknown[];
        recordCount: number;
      };
      citedSources?: unknown[];
    };
  };
  assert.equal(payload.kind, "answer");
  assert.equal(payload.answer.summary, undefined);
  assert.equal(
    payload.answer.simpleSummary?.lead,
    "Regulators proposed reorganising electricity grid charges from 2029.",
  );
  assert.equal(payload.answer.simpleSummary?.points.length, 1);
  assert.equal(payload.answer.simpleSummary?.recordCount, 1);
  assert.equal(payload.answer.simpleSummary?.sources.length, 1);
  assert.equal(payload.answer.citedSources?.length, 1);
});

test("ask rejects payloads over 16 KB with 413 before database or model work", async () => {
  let dbCalled = false;
  const deps = {
    database: () => {
      dbCalled = true;
      throw new Error("database should not be called");
    },
    authorize: async () => {
      throw new Error("authorize should not be called");
    },
    selectForAnswer: async () => {
      throw new Error("selectForAnswer should not be called");
    },
    answerProceedings: async () => {
      throw new Error("answerProceedings should not be called");
    },
  };

  const declaredLarge = await handleAskPost(
    new Request("http://localhost:3000/api/ask", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        "content-length": "20000",
      },
      body: JSON.stringify({ question: "Housing?" }),
    }),
    deps,
  );
  assert.equal(declaredLarge.status, 413);
  assert.deepEqual(await declaredLarge.json(), {
    error: { code: "invalid_request", message: "Request body is too large." },
  });

  const streamedLarge = await handleAskPost(
    streamedRequest(
      "http://localhost:3000/api/ask",
      JSON.stringify({ question: "x".repeat(17_000) }),
      {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
    ),
    deps,
  );
  assert.equal(streamedLarge.status, 413);
  assert.equal(await code(streamedLarge), "invalid_request");
  assert.equal(dbCalled, false);
});

test("ask returns 503 service_paused before body parsing or DB work when disabled", async (t) => {
  withEnv(t, { READER_ACCESS_MODE: "disabled" });

  const response = await handleAskPost(
    request("http://localhost:3000", { question: "x".repeat(20_000) }),
    {
      database: () => {
        throw new Error("database should not be called");
      },
      authorize: async () => {
        throw new Error("authorize should not be called");
      },
      selectForAnswer: async () => {
        throw new Error("selectForAnswer should not be called");
      },
      answerProceedings: async () => {
        throw new Error("answerProceedings should not be called");
      },
    },
  );
  assert.equal(response.status, 503);
  assert.equal(await code(response), "service_paused");
});

test("ask enforces per-client IPv6 /64 concurrency cap and releases slots on completion and error", async (t) => {
  withEnv(t, {
    READER_ACCESS_MODE: "public",
    READER_BOT_VERIFICATION_BYPASS: "1",
    READER_TRUSTED_PROXY_MODE: "traefik",
    READER_PUBLIC_MAX_CONCURRENT_PER_CLIENT: "1",
    READER_PUBLIC_BURST_LIMIT_PER_MINUTE: "20",
    READER_PUBLIC_DAILY_LIMIT: "20",
    READER_GLOBAL_DAILY_LIMIT: "100",
  });

  const limiter = createPublicClientLimiter();
  const fakeClient = {
    $queryRawUnsafe: async () => [{ questions_count: 1 }],
    $disconnect: async () => {},
  } as unknown as PrismaClient;

  let resolveFirst!: () => void;
  const firstInFlight = new Promise<void>((resolve) => {
    resolveFirst = resolve;
  });
  let firstStarted!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });

  let callNumber = 0;
  let databaseCalls = 0;
  let secondSelectionRan = false;
  const deps = {
    database: () => {
      databaseCalls += 1;
      return fakeClient;
    },
    authorize: (
      client: Parameters<typeof authorizeReaderSession>[0],
      headers: Parameters<typeof authorizeReaderSession>[1],
      options?: Parameters<typeof authorizeReaderSession>[2],
    ) =>
      authorizeReaderSession(client, headers, {
        ...options,
        publicLimiter: limiter,
      }),
    selectForAnswer: async () => {
      if (callNumber === 1) {
        secondSelectionRan = true;
      }
      return {
        kind: "selected" as const,
        matched: 1,
        dossiers: [makeDossier("339848", { type: "Kleine Anfrage" })],
      };
    },
    answerProceedings: async () => {
      callNumber += 1;
      if (callNumber === 1) {
        firstStarted();
        await firstInFlight;
        throw new Error("boom");
      }
      return {
        language: "en" as const,
        status: "supported" as const,
        matched: 1,
        sections: [],
        limitation: null,
      };
    },
  };

  const makeIpv6Request = (ip: string) =>
    new Request("https://klarantwort.app/api/ask", {
      method: "POST",
      headers: {
        host: "klarantwort.app",
        origin: "https://klarantwort.app",
        "content-type": "application/json",
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({ question: "Housing costs?" }),
    });

  const firstPromise = handleAskPost(
    makeIpv6Request("2001:db8:cafe:1::1"),
    deps,
  );
  await startedPromise;

  // A concurrent request from another host in the same /64 is refused with 429 + Retry-After
  // without instantiating a database client.
  const dbCallsBeforeConcurrent = databaseCalls;
  const concurrent = await handleAskPost(
    makeIpv6Request("2001:db8:cafe:1::9999"),
    deps,
  );
  assert.equal(concurrent.status, 429);
  assert.equal(databaseCalls, dbCallsBeforeConcurrent);
  assert.ok(Number(concurrent.headers.get("retry-after")) >= 1);
  const concurrentBody = (await concurrent.json()) as {
    error: { code: string; reason: string; message: string };
  };
  assert.equal(concurrentBody.error.code, "rate_limited");
  assert.equal(concurrentBody.error.reason, "concurrency");
  assert.doesNotMatch(concurrentBody.error.message, /\d/);
  assert.equal(secondSelectionRan, false);

  // Even when the first request errors out, the concurrency slot is released.
  resolveFirst();
  const firstResponse = await firstPromise;
  assert.equal(firstResponse.status, 500);

  const afterError = await handleAskPost(
    makeIpv6Request("2001:db8:cafe:1::42"),
    deps,
  );
  assert.equal(afterError.status, 200);
});
