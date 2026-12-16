import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import type { Dossier, ExplainerProvider } from "../src/dip/explain/index.js";
import {
  buildProceedingsPromptItems,
  generateProceedingsSummary,
  proceedingsSnapshotFingerprint,
  shortenOfficialTitle,
  validateProceedingsSummaryResponse,
} from "../src/dip/explain/proceedings-summary.js";
import {
  loadOrCreateReaderSummary,
  summaryCacheKey,
} from "../src/dip/explain/summary-cache.js";
import { RateLimitedError } from "../src/jobs/index.js";
import { summarizeProceedings } from "../src/reader/ask.js";
import { resolveScopeToggle } from "../src/reader/selection.js";
import { decorateProceedingsSummary } from "../src/reader/source-context.js";
import { makeDossier } from "./dossier-fixture.js";

const unusedClient = {} as PrismaClient;

function makeMemorySummaryClient(options: { failWrite?: boolean } = {}) {
  const rows = new Map<string, { summary: unknown }>();
  const client = {
    readerSummary: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        rows.get(where.key) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { summary: unknown };
        update: { summary: unknown };
      }) => {
        if (options.failWrite) {
          throw new Error("simulated database write failure");
        }
        const summary = rows.has(where.key) ? update.summary : create.summary;
        rows.set(where.key, { summary });
        return { key: where.key, summary };
      },
    },
  } as unknown as PrismaClient;
  return { client, rows };
}

function makeSummaryProvider(
  identity: string,
  summarizeProceedings: ExplainerProvider["summarizeProceedings"],
): ExplainerProvider {
  return {
    identity,
    proceedingsSummaryIdentity: identity,
    generate: async () => {
      throw new Error("unused");
    },
    verify: async () => {
      throw new Error("unused");
    },
    translate: async () => {
      throw new Error("unused");
    },
    translateTerms: async () => {
      throw new Error("unused");
    },
    summarizeProceedings,
  };
}

test("valid structured summary preserves reading order and attaches validated source links with context", async () => {
  const d1 = makeDossier("336979", { deliberationState: "Abgelehnt" });
  const d2 = makeDossier("340178", {
    type: "Schriftliche Frage",
    deliberationState: "Beantwortet",
    lastActivity: "2026-10-02T00:00:00.000Z",
  });

  const summary = await summarizeProceedings(
    unusedClient,
    {
      question: "How should electricity grid charges be reorganised from 2029?",
      language: "en",
      dossiers: [d1, d2],
    },
    async () => ({
      lead: "Two parliamentary proceedings address electricity grid charges and related energy reforms.",
      items: [
        // Deliberately reversed order from model to verify reading order preservation.
        {
          proceedingApiId: "340178",
          topic: "Written question on grid charge projections to 2045",
          relevance:
            "Asks the government how electricity grid charges are expected to develop.",
        },
        {
          proceedingApiId: "336979",
          topic: "Electricity sector law reform bill",
          relevance:
            "Proposed legal changes to renewable energy and grid rules before being rejected.",
        },
      ],
    }),
  );

  assert.equal(summary.fallback, undefined);
  assert.equal(summary.language, "en");
  assert.equal(
    summary.lead,
    "Two parliamentary proceedings address electricity grid charges and related energy reforms.",
  );
  assert.deepEqual(
    summary.items.map((item) => ({
      id: item.proceedingApiId,
      topic: item.topic,
      type: item.type,
      stage: item.stage,
      sourceUrl: item.sourceUrl,
    })),
    [
      {
        id: "336979",
        topic: "Electricity sector law reform bill",
        type: "Legislation",
        stage: "Rejected",
        sourceUrl: "/source/proceeding/336979",
      },
      {
        id: "340178",
        topic: "Written question on grid charge projections to 2045",
        type: "Written question",
        stage: "Answered",
        sourceUrl: "/source/proceeding/340178",
      },
    ],
  );

  const decorated = decorateProceedingsSummary(summary, {
    language: "en",
    question: "How should electricity grid charges be reorganised from 2029?",
    proceedingApiIds: ["336979", "340178"],
    all: true,
  });
  assert.equal(
    decorated.items[0]?.sourceUrl,
    "/source/proceeding/336979?l=en&q=How+should+electricity+grid+charges+be+reorganised+from+2029%3F&a=1&p=336979&p=340178",
  );
  assert.equal(
    decorated.items[1]?.sourceUrl,
    "/source/proceeding/340178?l=en&q=How+should+electricity+grid+charges+be+reorganised+from+2029%3F&a=1&p=336979&p=340178",
  );
});

test("unknown proceeding IDs are stripped and omitted shown proceedings receive clean metadata fallback items", async () => {
  const d1 = makeDossier("336979");
  const d2 = makeDossier("340178");

  const validated = validateProceedingsSummaryResponse(
    {
      lead: "These proceedings cover grid charges.",
      items: [
        {
          proceedingApiId: "999999",
          topic: "Hallucinated proceeding",
          relevance: "Should be dropped.",
        },
        {
          proceedingApiId: "336979",
          topic: "Energy sector amendment bill",
          relevance: "Covers EU electricity market rules.",
        },
      ],
    },
    ["336979", "340178"],
  );
  assert.deepEqual(
    validated?.items.map((item) => item.proceedingApiId),
    ["336979"],
  );

  const summary = await summarizeProceedings(
    unusedClient,
    {
      question: "grid charges",
      language: "en",
      dossiers: [d1, d2],
    },
    async () => ({
      lead: "These proceedings cover grid charges.",
      items: [
        {
          proceedingApiId: "999999",
          topic: "Hallucinated proceeding",
          relevance: "Should be dropped.",
        },
        {
          proceedingApiId: "336979",
          topic: "Energy sector amendment bill",
          relevance: "Covers EU electricity market rules.",
        },
      ],
    }),
  );

  assert.deepEqual(
    summary.items.map((item) => item.proceedingApiId),
    ["336979", "340178"],
  );
  assert.equal(summary.items[0]?.topic, "Energy sector amendment bill");
  // Omitted proceeding falls back to stored German title with lang="de"
  assert.equal(summary.items[1]?.topic, "Gesetz zur Reform 340178");
  assert.equal(summary.items[1]?.topicLang, "de");
  assert.equal(summary.items[1]?.sourceUrl, "/source/proceeding/340178");
});

test("provider failure or empty valid output falls back deterministically in English and German", async () => {
  const d1 = makeDossier("336979", { deliberationState: "Abgelehnt" });

  const onError = await summarizeProceedings(
    unusedClient,
    {
      question: "How should grid charges change?",
      language: "en",
      dossiers: [d1],
    },
    async () => {
      throw new RateLimitedError("rate limited", 1_000);
    },
  );
  assert.equal(onError.fallback, true);
  assert.equal(
    onError.lead,
    "1 parliamentary proceeding matched your question.",
  );
  assert.equal(onError.items.length, 1);
  assert.equal(onError.items[0]?.proceedingApiId, "336979");
  assert.equal(onError.items[0]?.topic, "Gesetz zur Reform 336979");
  assert.equal(onError.items[0]?.topicLang, "de");
  assert.equal(onError.items[0]?.stage, "Rejected");
  assert.equal(onError.items[0]?.sourceUrl, "/source/proceeding/336979");

  const onUnknownOnlyDe = await summarizeProceedings(
    unusedClient,
    {
      question: "Wie ändern sich die Netzentgelte?",
      language: "de",
      dossiers: [d1, makeDossier("340178")],
    },
    async () => ({
      lead: "Zwei Vorgänge.",
      items: [
        {
          proceedingApiId: "not-in-shown-set",
          topic: "Fremder Vorgang",
          relevance: "Ungültig.",
        },
      ],
    }),
  );
  assert.equal(onUnknownOnlyDe.fallback, true);
  assert.equal(
    onUnknownOnlyDe.lead,
    "2 parlamentarische Vorgänge passen zu Ihrer Frage.",
  );
  assert.equal(onUnknownOnlyDe.items.length, 2);
  assert.equal(onUnknownOnlyDe.items[0]?.topicLang, undefined);
});

test("partial model responses are returned without poisoning the cache and previously cached partial rows self-heal", async () => {
  const d1 = makeDossier("336979");
  const d2 = makeDossier("340178");
  const { client, rows } = makeMemorySummaryClient();
  let calls = 0;

  const partialThenComplete = makeSummaryProvider(
    "unit-partial-provider",
    async () => {
      calls++;
      if (calls === 1) {
        return {
          lead: "Partial lead.",
          items: [
            {
              proceedingApiId: "336979",
              topic: "First proceeding",
              relevance: "Covers grid charges.",
            },
          ],
        };
      }
      return {
        lead: "Complete lead.",
        items: [
          {
            proceedingApiId: "336979",
            topic: "First proceeding",
            relevance: "Covers grid charges.",
          },
          {
            proceedingApiId: "340178",
            topic: "Second proceeding",
            relevance: "Covers long-term projections.",
          },
        ],
      };
    },
  );

  const first = await generateProceedingsSummary(
    client,
    { question: "grid charges", language: "en", dossiers: [d1, d2] },
    partialThenComplete,
  );
  assert.equal(first?.items.length, 1);
  assert.equal(rows.size, 0);

  const second = await generateProceedingsSummary(
    client,
    { question: "grid charges", language: "en", dossiers: [d1, d2] },
    partialThenComplete,
  );
  assert.equal(calls, 2);
  assert.equal(second?.items.length, 2);
  assert.equal(rows.size, 1);

  // Simulate a stale partial row written earlier: next read must heal it.
  const [onlyKey] = [...rows.keys()];
  rows.set(onlyKey!, { summary: first });
  const healed = await generateProceedingsSummary(
    client,
    { question: "grid charges", language: "en", dossiers: [d1, d2] },
    partialThenComplete,
  );
  assert.equal(calls, 3);
  assert.equal(healed?.items.length, 2);
});

test("cache write failure is non-fatal and still returns the generated summary", async () => {
  const { client } = makeMemorySummaryClient({ failWrite: true });
  const value = await loadOrCreateReaderSummary(client, {
    key: "write-failure-key",
    kind: "proceedings",
    language: "en",
    parseCached: () => null,
    generate: async () => ({
      value: { lead: "Valid summary", items: [] },
      cacheable: true,
    }),
  });
  assert.deepEqual(value, { lead: "Valid summary", items: [] });
});

test("cache key sorts underlying record versions and invalidates on version, document, language, question, kind, or provider changes", () => {
  const d1 = makeDossier("100");
  const d2 = makeDossier("200");

  const fpA = proceedingsSnapshotFingerprint([d1, d2]);
  const fpB = proceedingsSnapshotFingerprint([d2, d1]);
  assert.deepEqual(fpA, fpB);

  const keyBase = summaryCacheKey({
    kind: "proceedings",
    question: "  How  should grid charges change? ",
    language: "en",
    snapshot: fpA,
    providerIdentity: "prov-1",
  });
  const keyNormalized = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: fpB,
    providerIdentity: "prov-1",
  });
  assert.equal(keyBase, keyNormalized);

  const keyDiffKind = summaryCacheKey({
    kind: "answer",
    question: "How should grid charges change?",
    language: "en",
    snapshot: fpA,
    providerIdentity: "prov-1",
  });
  assert.notEqual(keyDiffKind, keyBase);

  const keyDiffLang = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "de",
    snapshot: fpA,
    providerIdentity: "prov-1",
  });
  assert.notEqual(keyDiffLang, keyBase);

  const keyDiffProvider = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: fpA,
    providerIdentity: "prov-2",
  });
  assert.notEqual(keyDiffProvider, keyBase);

  const d1Bumped = makeDossier("100", { proceedingVersionNo: 2 });
  const keyDiffProceedingVersion = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: proceedingsSnapshotFingerprint([d1Bumped, d2]),
    providerIdentity: "prov-1",
  });
  assert.notEqual(keyDiffProceedingVersion, keyBase);

  const d1DocBumped = makeDossier("100", {
    evidence: [
      {
        ...d1.evidence[0]!,
        versionNo: 2,
      },
    ],
  });
  const keyDiffDocVersion = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: proceedingsSnapshotFingerprint([d1DocBumped, d2]),
    providerIdentity: "prov-1",
  });
  assert.notEqual(keyDiffDocVersion, keyBase);

  const d1StepBumped = makeDossier("100", {
    steps: [
      {
        ...d1.steps[0]!,
        versionNo: 3,
      },
    ],
  });
  const keyDiffStepVersion = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: proceedingsSnapshotFingerprint([d1StepBumped, d2]),
    providerIdentity: "prov-1",
  });
  assert.notEqual(keyDiffStepVersion, keyBase);

  const keyDiffAssembly = summaryCacheKey({
    kind: "proceedings",
    question: "How should grid charges change?",
    language: "en",
    snapshot: fpA,
    providerIdentity: "prov-1",
    assemblyVersion: 2,
  });
  assert.notEqual(keyDiffAssembly, keyBase);
});

test("long official legal titles are trimmed cleanly in fallback while preserving fullTopic", async () => {
  const euTitle =
    "Vorschlag für eine Verordnung des Europäischen Parlaments und des Rates über die Zusammenarbeit zwischen den nationalen Behörden und der Kommission bei der Durchsetzung der Verbraucherschutzgesetze in der Union, zur Änderung der Richtlinie (EU) 2019/1937, der Verordnungen (EG) Nr. 261/2004, (EG) Nr. 1107/2006, (EG) Nr. 1008/2008, (EU) Nr. 1177/2010, (EU) Nr. 181/2011, (EU) Nr. 1024/2012, (EU) 2018/302 und (EU) 2021/782 sowie zur Aufhebung der Verordnung (EU) 2017/2394 KOM(2026) 1120 endg.; Ratsdok. 15822/26";

  const trimmed = shortenOfficialTitle(euTitle);
  assert.ok(trimmed.short.length <= 120, `too long: ${trimmed.short.length}`);
  assert.equal(trimmed.full, euTitle);
  assert.equal(trimmed.short.includes("2019/1937"), false);
  assert.equal(trimmed.short.includes("KOM(2026)"), false);

  const shortTitle = "Haushaltsbegleitgesetz 2027";
  assert.deepEqual(shortenOfficialTitle(shortTitle), { short: shortTitle });

  const dossier = makeDossier("400001", { title: euTitle });
  const fallback = await summarizeProceedings(
    unusedClient,
    { question: "consumer rights", language: "en", dossiers: [dossier] },
    async () => null,
  );
  assert.equal(fallback.items[0]?.topic, trimmed.short);
  assert.equal(fallback.items[0]?.fullTopic, euTitle);
  assert.equal(fallback.items[0]?.topicLang, "de");
});

test("large Show-all proceeding sets slim per-proceeding prompt payload to stay fast and reliable", () => {
  const manySteps = Array.from({ length: 8 }, (_, index) => ({
    ...makeDossier("1").steps[0]!,
    apiId: `step-1-${index}`,
  }));
  const manyEvidence = Array.from({ length: 5 }, (_, index) => ({
    ...makeDossier("1").evidence[0]!,
    apiId: `doc-1-${index}`,
    passage: `Relevant passage number ${index} about electricity rules.`,
    excerpt: {
      status: "excerpt-eligible",
      text: `Relevant passage number ${index} about electricity rules.`,
    },
  })) as unknown as Dossier["evidence"];

  const fourDossiers = ["1", "2", "3", "4"].map((id) =>
    makeDossier(id, { steps: manySteps, evidence: manyEvidence }),
  );
  const compactItems = buildProceedingsPromptItems(fourDossiers);
  assert.equal(compactItems[0]?.steps.length, 2);
  assert.equal(compactItems[0]?.excerpts.length, 1);

  const threeItems = buildProceedingsPromptItems(fourDossiers.slice(0, 3));
  assert.equal(threeItems[0]?.steps.length, 6);
  assert.equal(threeItems[0]?.excerpts.length, 3);
});

test("scope toggle distinguishes unpinned Show top N from pinned Show selected return links", () => {
  assert.deepEqual(
    resolveScopeToggle({ all: false, pinnedCount: 0, shown: 3, matched: 7 }),
    { kind: "show_all", count: 7 },
  );
  assert.deepEqual(
    resolveScopeToggle({ all: true, pinnedCount: 0, shown: 7, matched: 7 }),
    { kind: "show_top", count: 3 },
  );
  assert.deepEqual(
    resolveScopeToggle({ all: true, pinnedCount: 1, shown: 7, matched: 7 }),
    { kind: "show_selected", count: 1 },
  );
  assert.deepEqual(
    resolveScopeToggle({ all: true, pinnedCount: 2, shown: 7, matched: 7 }),
    { kind: "show_selected", count: 2 },
  );
  assert.equal(
    resolveScopeToggle({ all: true, pinnedCount: 0, shown: 3, matched: 3 }),
    null,
  );
  assert.equal(
    resolveScopeToggle({ all: false, pinnedCount: 1, shown: 1, matched: 1 }),
    null,
  );
});
