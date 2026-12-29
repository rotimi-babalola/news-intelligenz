import type { PrismaClient } from "../../generated/prisma/client";
import { createSingleFlight } from "../../in-flight";
import { MAX_BRIEF_QUESTION_LENGTH } from "../constants";
import { findProceedingBrief, saveProceedingBrief } from "../db/index";
import { orphanBrief } from "./brief";
import { synthesizeBrief } from "./claims";
import { createBriefSnapshot } from "./evidence";
import {
  chatCompletionsProvider,
  emptyUsage,
  type ExplainerProvider,
} from "./provider";
import type { BriefLanguage, Dossier, ProceedingBrief } from "./types";

type BriefRequest = {
  question: string;
  language: BriefLanguage;
  dossier: Dossier;
};

const coalesceBrief = createSingleFlight();

export async function generateProceedingBrief(
  prisma: PrismaClient,
  { question, language, dossier }: BriefRequest,
  provider: ExplainerProvider = chatCompletionsProvider(),
  options: { beforeSpend?: () => Promise<void> } = {},
): Promise<ProceedingBrief> {
  if (!question.trim() || question.length > MAX_BRIEF_QUESTION_LENGTH)
    throw new Error("Question must contain 1–1000 characters");
  if (language !== "en" && language !== "de")
    throw new Error("Unsupported language");
  if (dossier.parentMissing)
    return orphanBrief(dossier, language, question.trim());

  const snapshot = await createBriefSnapshot(prisma, dossier);
  const key = snapshot.cacheKey({
    question,
    language,
    providerIdentity: provider.identity,
  });

  // Identical questions arriving together share one generation and one lazy
  // spend-guard charge. Process-local: a multi-instance deployment needs a
  // shared lock (see #134).
  return coalesceBrief.guarded(key, {
    check: async () => {
      const cached = await findProceedingBrief(prisma, key);
      if (!cached) return { hit: false };
      return {
        hit: true,
        value: {
          ...(cached.answer as ProceedingBrief),
          retrievalRelevance: dossier.ranking.strongestEvidence,
        },
      };
    },
    beforeSpend: options.beforeSpend,
    run: async () => {
      const startedAt = Date.now();
      const { evidence, documentVersions } = await snapshot.collectEvidence();
      const answer = await synthesizeBrief({
        dossier,
        steps: snapshot.current.steps,
        evidence,
        question,
        language,
        provider,
      });
      await snapshot.assertUnchanged(documentVersions);
      await saveProceedingBrief(prisma, key, dossier.apiId, language, answer);
      const usage = provider.usage?.() ?? emptyUsage();
      // No raw question: the hash is enough to correlate a slow or costly brief.
      console.info(
        JSON.stringify({
          event: "proceeding_brief",
          apiId: dossier.apiId,
          language,
          questionHash: key.slice(0, 12),
          durationMs: Date.now() - startedAt,
          ...usage,
        }),
      );
      return answer;
    },
  });
}
