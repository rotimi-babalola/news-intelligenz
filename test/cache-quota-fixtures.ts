import assert from "node:assert/strict";
import { EMBEDDING_DIMENSIONS } from "../src/dip/constants.js";
import {
  findQueryEmbedding,
  saveProceedingBrief,
  saveQueryEmbedding,
  saveReaderSummary,
} from "../src/dip/db/index.js";
import { answerSnapshotFingerprint } from "../src/dip/explain/answer-summary.js";
import { createBriefSnapshot } from "../src/dip/explain/evidence.js";
import {
  type ExplainerProvider,
  type ProceedingBrief,
} from "../src/dip/explain/index.js";
import { simpleSnapshotFingerprint } from "../src/dip/explain/simple-summary.js";
import { summaryCacheKey } from "../src/dip/explain/summary-cache.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { buildAnswerSummaryCatalog } from "../src/reader/answer-summary.js";
import { groupedAnswer, toSectionInput } from "../src/reader/grouped.js";
import { buildSimpleSummaryProceedings } from "../src/reader/simple-summary.js";
import { makeDossier } from "./dossier-fixture.js";

export const unitVector = Array.from(
  { length: EMBEDDING_DIMENSIONS },
  (_, i) => (i === 0 ? 1 : 0),
);

export function makeQueryEmbeddingStore(prisma: PrismaClient) {
  return {
    load: (key: string) => findQueryEmbedding(prisma, key),
    save: (key: string, vector: number[]) =>
      saveQueryEmbedding(prisma, key, vector),
  };
}

export async function seedDossierRecord(
  prisma: PrismaClient,
  dossier: ReturnType<typeof makeDossier>,
  now: Date,
) {
  const procVersionNo = dossier.proceedingVersionNo ?? 1;
  await prisma.proceeding.create({
    data: {
      apiId: dossier.apiId,
      title: dossier.title ?? `Gesetz ${dossier.apiId}`,
      proceedingType: dossier.type ?? "Gesetzgebung",
      electoralTerm: 21,
      deliberationState: dossier.deliberationState,
      sourceUpdatedAt: now,
      metadata: {},
      latestVersionNo: procVersionNo,
    },
  });
  await prisma.proceedingVersion.create({
    data: {
      proceedingApiId: dossier.apiId,
      versionNo: procVersionNo,
      contentHash: `hash-${dossier.apiId}-${procVersionNo}`,
      snapshot: {},
      sourceUpdatedAt: now,
    },
  });
  for (const step of dossier.steps) {
    await prisma.proceedingStep.create({
      data: {
        apiId: step.apiId,
        proceedingApiId: dossier.apiId,
        institution: step.institution,
        stepLabel: step.label ?? "Gesetzentwurf",
        title: step.title,
        documentType: step.documentType ?? "Drucksache",
        documentDate: step.documentDate ? new Date(step.documentDate) : now,
        sourceUpdatedAt: now,
        metadata: {},
        latestVersionNo: step.versionNo,
      },
    });
    await prisma.proceedingStepVersion.create({
      data: {
        stepApiId: step.apiId,
        versionNo: step.versionNo,
        contentHash: `hash-${step.apiId}-${step.versionNo}`,
        snapshot: { text: step.text ?? "" },
        sourceUpdatedAt: now,
      },
    });
    if (step.document) {
      await prisma.documentReference.create({
        data: {
          stepApiId: step.apiId,
          proceedingApiId: dossier.apiId,
          referenceId: step.document.referenceId,
          documentNumber: step.document.number,
          pdfUrl: step.document.pdfUrl,
          metadata: {},
        },
      });
    }
  }
}

export function makeExplainerProvider(
  identity: string,
  onCall: (op: string) => void,
  override: Partial<ExplainerProvider> = {},
): ExplainerProvider {
  return {
    identity,
    answerSummaryIdentity: identity,
    simpleSummaryIdentity: identity,
    proceedingsSummaryIdentity: identity,
    generate: async () => {
      onCall("generate");
      throw new Error("should not call provider.generate on cache hit");
    },
    verify: async () => {
      onCall("verify");
      throw new Error("should not call provider.verify on cache hit");
    },
    translate: async () => {
      onCall("translate");
      return { claims: [] };
    },
    translateTerms: async () => {
      onCall("translateTerms");
      return { terms: [] };
    },
    summarizeAnswer: async () => {
      onCall("summarizeAnswer");
      return {
        lead: { text: "Fresh summary lead.", claimIds: ["c1"] },
        points: [{ text: "Fresh summary point.", claimIds: ["c1"] }],
      };
    },
    summarizeSimple: async () => {
      onCall("summarizeSimple");
      return {
        lead: { text: "Fresh simple lead.", claimIds: ["c1"] },
        points: [{ text: "Fresh simple point.", claimIds: ["c1"] }],
      };
    },
    ...override,
  };
}

function makeCachedBrief(apiId: string, question: string): ProceedingBrief {
  return {
    proceedingApiId: apiId,
    question,
    language: "en",
    answerConfidence: "supported",
    retrievalRelevance: 0.9,
    missing: [],
    claims: {
      answer: [
        {
          text: "Grid charges are proposed to change from 2029.",
          quote: "Grid charges are proposed to change from 2029.",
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
  };
}

export async function seedCachedAnswer(
  prisma: PrismaClient,
  {
    dossier,
    question,
    identity,
    now,
    includeSimple = true,
  }: {
    dossier: ReturnType<typeof makeDossier>;
    question: string;
    identity: string;
    now: Date;
    includeSimple?: boolean;
  },
) {
  await seedDossierRecord(prisma, dossier, now);
  const brief = makeCachedBrief(dossier.apiId, question);
  const snapshot = await createBriefSnapshot(prisma, dossier);
  const briefKey = snapshot.cacheKey({
    question,
    language: "en",
    providerIdentity: identity,
  });
  await saveProceedingBrief(prisma, briefKey, dossier.apiId, "en", brief);

  const base = groupedAnswer(
    "en",
    [toSectionInput({ dossier, brief }, "en")],
    1,
  );
  const { sectionRecords } = buildAnswerSummaryCatalog(base.sections);
  const firstClaimId = sectionRecords[0]?.claims[0]?.id;
  assert.ok(firstClaimId);

  const answerKey = summaryCacheKey({
    kind: "answer",
    question,
    language: "en",
    snapshot: answerSnapshotFingerprint([dossier], sectionRecords),
    providerIdentity: identity,
  });
  await saveReaderSummary(prisma, {
    key: answerKey,
    kind: "answer",
    language: "en",
    summary: {
      lead: { text: "Cached detailed lead.", claimIds: [firstClaimId] },
      points: [{ text: "Cached detailed point.", claimIds: [firstClaimId] }],
    },
  });

  if (includeSimple) {
    const proceedings = buildSimpleSummaryProceedings(base.sections);
    const simpleKey = summaryCacheKey({
      kind: "simple",
      question,
      language: "en",
      snapshot: simpleSnapshotFingerprint(
        [dossier],
        proceedings,
        sectionRecords,
      ),
      providerIdentity: identity,
    });
    await saveReaderSummary(prisma, {
      key: simpleKey,
      kind: "simple",
      language: "en",
      summary: {
        lead: { text: "Cached simple lead.", claimIds: [firstClaimId] },
        points: [{ text: "Cached simple point.", claimIds: [firstClaimId] }],
      },
    });
  }
}
