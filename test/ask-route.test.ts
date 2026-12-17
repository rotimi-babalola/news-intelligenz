import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { handleAskPost } from "../app/api/ask/handler.js";
import { POST } from "../app/api/ask/route.js";
import { makeDossier } from "./dossier-fixture.js";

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
      answerProceedings: async () => ({
        language: "en",
        status: "supported",
        matched: 1,
        limitation: null,
        sections: [
          {
            proceeding: {
              apiId: "339848",
              title: "Reform der Stromnetzentgelte",
              type: "Minor interpellation",
              deliberationState: "Answered",
              lastActivity: "2026-10-15T00:00:00.000Z",
            },
            reason: "answered",
            answer: {
              language: "en",
              status: "supported",
              shortAnswer: [
                {
                  text: "Draft proposes new grid charges from 2029.",
                  citation: {
                    label: "Minor interpellation, p. 1",
                    url: "/source/document/291709?page=1&step=701888",
                  },
                },
              ],
              limitation: null,
            },
          },
        ],
        summary: {
          lead: "A draft proposes reorganising electricity grid charges from 2029.",
          leadCitations: [
            {
              label: "Minor interpellation, p. 1",
              url: "/source/document/291709?page=1&step=701888",
            },
          ],
          points: [
            {
              text: "The reform is proposed to take effect from 2029.",
              citations: [
                {
                  label: "Minor interpellation, p. 1",
                  url: "/source/document/291709?page=1&step=701888",
                },
              ],
            },
          ],
        },
        citedSources: [
          {
            kind: "document",
            label: "Minor interpellation, p. 1",
            url: "/source/document/291709?page=1&step=701888",
          },
        ],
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
