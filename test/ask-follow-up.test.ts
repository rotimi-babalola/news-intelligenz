import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { POST } from "../app/api/ask/follow-up/route.js";
import {
  FOLLOW_UP_PINNED_EVIDENCE_FLOOR,
  FOLLOW_UP_SWITCH_CANDIDATE_FLOOR,
  FOLLOW_UP_SWITCH_MARGIN,
  PROCEEDING_SELECTION_LIMIT,
} from "../src/dip/constants.js";
import type { Dossier } from "../src/dip/explain/types.js";
import { selectForFollowUp } from "../src/reader/ask.js";
import {
  areAskFollowUpsEnabled,
  askAbstainHref,
  decideFollowUp,
} from "../src/reader/follow-up.js";

const unusedClient = {} as PrismaClient;

const followUpRequest = (
  origin: string,
  body: unknown = {},
  contentType = "application/json",
) =>
  new Request("http://localhost:3000/api/ask/follow-up", {
    method: "POST",
    headers: {
      host: "localhost:3000",
      origin,
      "content-type": contentType,
    },
    body: JSON.stringify(body),
  });

const dossier = (
  apiId: string,
  strongestEvidence: number,
  options: {
    title?: string | null;
    type?: string | null;
    parentMissing?: boolean;
    hasEvidence?: boolean;
  } = {},
) =>
  ({
    apiId,
    parentMissing: options.parentMissing ?? false,
    title: options.title ?? `Proceeding ${apiId}`,
    type: options.type ?? "Gesetzgebung",
    evidence:
      (options.hasEvidence ?? strongestEvidence > 0)
        ? [{ entity: "vorgang", apiId, score: strongestEvidence }]
        : [],
    ranking: { strongestEvidence },
  }) as unknown as Dossier;

test("anaphoric follow-up stays pinned when no other proceeding clears both candidate floor and margin", () => {
  // Mirrors the calibrated DE omnibus case (Haushaltsgesetz 2027 at 0.6579).
  const decision = decideFollowUp({
    pinnedApiIds: ["340641"],
    pinnedDossiers: [dossier("340641", 0.5502)],
    globalDossiers: [
      dossier("338317", 0.6579, { title: "Haushaltsgesetz 2027" }),
    ],
    language: "de",
  });
  assert.equal(decision.kind, "answer");
  if (decision.kind === "answer") {
    assert.deepEqual(
      decision.dossiers.map((item) => item.apiId),
      ["340641"],
    );
  }
});

test("genuine topic shift prompts a switch naming the candidate proceeding and localized type", () => {
  const decision = decideFollowUp({
    pinnedApiIds: ["340174"],
    pinnedDossiers: [dossier("340174", 0.4273)],
    globalDossiers: [
      dossier("340641", 0.5726, {
        title: "Finanzierung der Hochschulen für angewandte Wissenschaften",
        type: "Kleine Anfrage",
      }),
    ],
    language: "en",
  });
  assert.equal(decision.kind, "switch");
  if (decision.kind === "switch") {
    assert.deepEqual(decision.candidate, {
      apiId: "340641",
      title: "Finanzierung der Hochschulen für angewandte Wissenschaften",
      type: "Minor interpellation",
    });
  }
});

test("switch detection uses per-language candidate floors and margins", () => {
  const score =
    (FOLLOW_UP_SWITCH_CANDIDATE_FLOOR.en +
      FOLLOW_UP_SWITCH_CANDIDATE_FLOOR.de) /
    2;
  const pinnedScore = score - FOLLOW_UP_SWITCH_MARGIN.de - 0.02;

  const english = decideFollowUp({
    pinnedApiIds: ["1"],
    pinnedDossiers: [dossier("1", pinnedScore)],
    globalDossiers: [dossier("2", score, { type: "Gesetzgebung" })],
    language: "en",
  });
  assert.equal(english.kind, "switch");

  const german = decideFollowUp({
    pinnedApiIds: ["1"],
    pinnedDossiers: [dossier("1", pinnedScore)],
    globalDossiers: [dossier("2", score, { type: "Gesetzgebung" })],
    language: "de",
  });
  assert.equal(german.kind, "answer");
});

test("declining a switch (forcePinned) keeps the pinned proceeding even when a candidate dominates", () => {
  const decision = decideFollowUp({
    pinnedApiIds: ["340174"],
    pinnedDossiers: [dossier("340174", 0.4273)],
    globalDossiers: [dossier("340641", 0.79, { type: "Kleine Anfrage" })],
    language: "en",
    forcePinned: true,
  });
  assert.equal(decision.kind, "answer");
  if (decision.kind === "answer") {
    assert.deepEqual(
      decision.dossiers.map((item) => item.apiId),
      ["340174"],
    );
  }
});

test("follow-up with no stored evidence or below the pinned floor abstains without switching", () => {
  const unembedded = decideFollowUp({
    pinnedApiIds: ["101"],
    pinnedDossiers: [dossier("101", 0, { hasEvidence: false })],
    globalDossiers: [dossier("200", 0.35)],
    language: "en",
  });
  assert.equal(unembedded.kind, "answer");
  if (unembedded.kind === "answer") {
    assert.deepEqual(unembedded.dossiers, []);
    assert.equal(unembedded.matched, 0);
  }

  const offCorpus = decideFollowUp({
    pinnedApiIds: ["340641"],
    pinnedDossiers: [
      dossier("340641", FOLLOW_UP_PINNED_EVIDENCE_FLOOR.en - 0.08),
    ],
    globalDossiers: [dossier("341789", 0.3809)],
    language: "en",
  });
  assert.equal(offCorpus.kind, "answer");
  if (offCorpus.kind === "answer") {
    assert.deepEqual(offCorpus.dossiers, []);
  }
});

test("multi-proceeding pins never propose an already-pinned proceeding as a switch candidate", () => {
  const decision = decideFollowUp({
    pinnedApiIds: ["1", "2"],
    pinnedDossiers: [dossier("1", 0.4), dossier("2", 0.78)],
    globalDossiers: [dossier("2", 0.78), dossier("3", 0.6)],
    language: "en",
  });
  assert.equal(decision.kind, "answer");
  if (decision.kind === "answer") {
    assert.deepEqual(
      decision.dossiers.map((item) => item.apiId),
      ["2", "1"],
    );
  }
});

test("missing, empty, or orphan pinned proceedings return typed errors", () => {
  const empty = decideFollowUp({
    pinnedApiIds: [],
    pinnedDossiers: [],
    globalDossiers: [dossier("200", 0.9)],
    language: "en",
  });
  assert.equal(empty.kind, "error");
  if (empty.kind === "error") assert.equal(empty.code, "proceeding_not_found");

  const missing = decideFollowUp({
    pinnedApiIds: ["999"],
    pinnedDossiers: [],
    globalDossiers: [],
    language: "en",
  });
  assert.equal(missing.kind, "error");
  if (missing.kind === "error")
    assert.equal(missing.code, "proceeding_not_found");

  const orphan = decideFollowUp({
    pinnedApiIds: ["10"],
    pinnedDossiers: [dossier("10", 0.8, { parentMissing: true })],
    globalDossiers: [],
    language: "de",
  });
  assert.equal(orphan.kind, "error");
  if (orphan.kind === "error") assert.equal(orphan.code, "proceeding_missing");
});

test("selectForFollowUp skips global search when forcePinned is set, enriches only surviving answers, and maps search errors", async () => {
  let seenGlobalLimit: number | undefined;
  let enrichCalls = 0;
  const ok = await selectForFollowUp(
    unusedClient,
    {
      question: "When does it take effect?",
      language: "en",
      proceedingApiIds: ["339848"],
      forcePinned: true,
    },
    async (_query, options) => {
      seenGlobalLimit = options.globalLimit;
      return {
        pinned: [dossier("339848", 0.5)],
        global: [],
        enrichPages: async (dossiers) => {
          enrichCalls += 1;
          return dossiers;
        },
      };
    },
  );
  assert.equal(seenGlobalLimit, 0);
  assert.equal(ok.kind, "answer");
  assert.equal(enrichCalls, 1);

  // Switch prompts and below-floor abstentions skip page enrichment.
  enrichCalls = 0;
  const switched = await selectForFollowUp(
    unusedClient,
    {
      question: "What funding do universities receive?",
      language: "en",
      proceedingApiIds: ["340174"],
    },
    async () => ({
      pinned: [dossier("340174", 0.35)],
      global: [dossier("340641", 0.72, { type: "Kleine Anfrage" })],
      enrichPages: async (dossiers) => {
        enrichCalls += 1;
        return dossiers;
      },
    }),
  );
  assert.equal(switched.kind, "switch");
  assert.equal(enrichCalls, 0);

  const abstained = await selectForFollowUp(
    unusedClient,
    {
      question: "What about lunar minerals?",
      language: "en",
      proceedingApiIds: ["340641"],
    },
    async () => ({
      pinned: [dossier("340641", 0.1)],
      global: [],
      enrichPages: async (dossiers) => {
        enrichCalls += 1;
        return dossiers;
      },
    }),
  );
  assert.equal(abstained.kind, "answer");
  if (abstained.kind === "answer") assert.deepEqual(abstained.dossiers, []);
  assert.equal(enrichCalls, 0);

  const failed = await selectForFollowUp(
    unusedClient,
    {
      question: "When does it take effect?",
      language: "en",
      proceedingApiIds: ["339848"],
    },
    async () => {
      throw new Error("embedding service down");
    },
  );
  assert.equal(failed.kind, "error");
  if (failed.kind === "error") assert.equal(failed.code, "search_failed");
});

test("follow-up route rejects foreign origins, non-JSON, missing pins, and invalid payloads", async () => {
  const foreign = await POST(
    followUpRequest("https://example.org", {
      question: "When?",
      language: "en",
      proceedingApiIds: ["339848"],
    }),
  );
  assert.equal(foreign.status, 403);

  const nonJson = await POST(
    followUpRequest(
      "http://localhost:3000",
      { question: "When?", language: "en", proceedingApiIds: ["339848"] },
      "text/plain",
    ),
  );
  assert.equal(nonJson.status, 403);

  const invalidJson = await POST(
    new Request("http://localhost:3000/api/ask/follow-up", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: "{bad json",
    }),
  );
  assert.equal(invalidJson.status, 400);

  const emptyPins = await POST(
    followUpRequest("http://localhost:3000", {
      question: "When?",
      language: "en",
      proceedingApiIds: [],
    }),
  );
  assert.equal(emptyPins.status, 400);

  const malformedPin = await POST(
    followUpRequest("http://localhost:3000", {
      question: "When?",
      language: "en",
      proceedingApiIds: ["abc"],
    }),
  );
  assert.equal(malformedPin.status, 400);

  const tooLong = await POST(
    followUpRequest("http://localhost:3000", {
      question: "a".repeat(1001),
      language: "en",
      proceedingApiIds: ["339848"],
    }),
  );
  assert.equal(tooLong.status, 400);

  const missingLanguage = await POST(
    followUpRequest("http://localhost:3000", {
      question: "When?",
      proceedingApiIds: ["339848"],
    }),
  );
  assert.equal(missingLanguage.status, 400);

  const tooManyPins = await POST(
    followUpRequest("http://localhost:3000", {
      question: "When?",
      language: "en",
      proceedingApiIds: Array.from(
        { length: PROCEEDING_SELECTION_LIMIT + 1 },
        (_, i) => String(i + 1),
      ),
    }),
  );
  assert.equal(tooManyPins.status, 400);
});

test("follow-up route returns a generic 500 error without leaking internal details when database is unconfigured", async (t) => {
  const previousUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  delete process.env.DATABASE_URL;

  const response = await POST(
    followUpRequest("http://localhost:3000", {
      question: "When does it take effect?",
      language: "en",
      proceedingApiIds: ["339848"],
    }),
  );
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    error: {
      code: "generation_failed",
      message: "Brief generation failed.",
    },
  });
});

test("areAskFollowUpsEnabled defaults off and enables only for explicit truthy values", () => {
  assert.equal(areAskFollowUpsEnabled({}), false);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "" }), false);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "0" }), false);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "false" }), false);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "yes" }), false);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "1" }), true);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: " true " }), true);
  assert.equal(areAskFollowUpsEnabled({ ASK_FOLLOW_UPS: "TRUE" }), true);
});

test("askAbstainHref points to home when follow-ups are disabled and #follow-up when enabled", () => {
  assert.equal(askAbstainHref(false), "/");
  assert.equal(askAbstainHref(true), "#follow-up");
});

test("follow-up route rejects payloads over 16 KB with 413 before database work", async (t) => {
  const previousUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  delete process.env.DATABASE_URL;

  const declaredLarge = await POST(
    new Request("http://localhost:3000/api/ask/follow-up", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
        "content-length": "20000",
      },
      body: JSON.stringify({
        question: "When?",
        language: "en",
        proceedingApiIds: ["339848"],
      }),
    }),
  );
  assert.equal(declaredLarge.status, 413);
  assert.deepEqual(await declaredLarge.json(), {
    error: { code: "invalid_request", message: "Request body is too large." },
  });

  const payload = new TextEncoder().encode(
    JSON.stringify({
      question: "x".repeat(17_000),
      language: "en",
      proceedingApiIds: ["339848"],
    }),
  );
  const streamedLarge = await POST(
    new Request("http://localhost:3000/api/ask/follow-up", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(payload);
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit),
  );
  assert.equal(streamedLarge.status, 413);
  assert.deepEqual(await streamedLarge.json(), {
    error: { code: "invalid_request", message: "Request body is too large." },
  });
});

test("follow-up route returns 503 service_paused before body parsing or DB work when disabled", async (t) => {
  const previousMode = process.env.READER_ACCESS_MODE;
  const previousUrl = process.env.DATABASE_URL;
  t.after(() => {
    if (previousMode === undefined) delete process.env.READER_ACCESS_MODE;
    else process.env.READER_ACCESS_MODE = previousMode;
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  });
  process.env.READER_ACCESS_MODE = "disabled";
  delete process.env.DATABASE_URL;

  const response = await POST(
    followUpRequest("http://localhost:3000", {
      question: "x".repeat(20_000),
      language: "en",
      proceedingApiIds: ["339848"],
    }),
  );
  assert.equal(response.status, 503);
  const body = (await response.json()) as { error: { code: string } };
  assert.equal(body.error.code, "service_paused");
});
