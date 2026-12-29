import type { PrismaClient } from "../../generated/prisma/client";
import { getProceedings } from "../proceedings/timeline";
import {
  addDocumentEvidence,
  buildDossiers,
  buildPinnedDossiers,
  hasCitablePageEvidence,
} from "./dossier-builders";
import type { EmbeddingConfig } from "./embedding";
import {
  resolveQueryEmbedding,
  searchDipByEmbedding,
  type EmbedQuery,
} from "./search";

async function enrichMissingPages(
  prisma: PrismaClient,
  config: EmbeddingConfig,
  embedding: number[],
  dossiers: ReturnType<typeof buildDossiers>,
) {
  const missing = dossiers
    .filter(
      (dossier) =>
        !dossier.parentMissing && !hasCitablePageEvidence(dossier.evidence),
    )
    .map((dossier) => dossier.apiId);
  if (!missing.length) return dossiers;
  // Step hits can fill the candidate window before a relevant PDF page appears.
  // The query allocates candidates per requested proceeding, so a
  // document-heavy proceeding cannot exhaust another's share.
  const documents = await searchDipByEmbedding(prisma, {
    config,
    embedding,
    limit: missing.length * 5,
    scope: { kind: "documents", proceedingIds: missing },
  });
  return addDocumentEvidence(dossiers, documents);
}

async function searchDossiersByEmbedding(
  prisma: PrismaClient,
  config: EmbeddingConfig,
  embedding: number[],
  limit: number,
) {
  // The search transaction holds the HNSW candidate-list setting and a timeout
  // wide enough for a no-index scan. `isCurrent` drops hits that changed meanwhile.
  const hits = await searchDipByEmbedding(prisma, {
    config,
    embedding,
    limit: Math.max(100, limit * 5),
  });
  const ids = [
    ...new Set(
      hits
        .map((hit) =>
          hit.entity === "vorgang" ? hit.apiId : hit.proceedingApiId,
        )
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  return buildDossiers(hits, await getProceedings(prisma, ids), limit);
}

async function searchPinnedDossiersByEmbedding(
  prisma: PrismaClient,
  config: EmbeddingConfig,
  embedding: number[],
  pinnedApiIds: string[],
) {
  const uniqueIds = [...new Set(pinnedApiIds)];
  if (!uniqueIds.length) return [];
  const [timelines, hits] = await Promise.all([
    getProceedings(prisma, uniqueIds),
    searchDipByEmbedding(prisma, {
      config,
      embedding,
      limit: Math.max(25, uniqueIds.length * 5),
      scope: { kind: "proceedings", proceedingIds: uniqueIds },
    }),
  ]);
  return buildPinnedDossiers(uniqueIds, hits, timelines);
}

export async function searchProceedingDossiers(
  prisma: PrismaClient,
  query: string,
  limit: number,
  options: {
    embed?: EmbedQuery;
    beforeSpend?: () => Promise<void>;
  } = {},
) {
  const { config, embedding } = await resolveQueryEmbedding(
    query,
    options.embed,
    { prisma, beforeSpend: options.beforeSpend },
  );
  const dossiers = await searchDossiersByEmbedding(
    prisma,
    config,
    embedding,
    limit,
  );
  return enrichMissingPages(prisma, config, embedding, dossiers);
}

// Embeds a follow-up question once, then searches both inside the pinned
// proceeding(s) and across the global corpus so switch detection and pinned
// evidence retrieval share one vector. Page enrichment is returned as a lazy
// step so switch prompts and abstentions skip the extra document scan.
export async function searchFollowUpDossiers(
  prisma: PrismaClient,
  query: string,
  {
    pinnedApiIds,
    globalLimit,
  }: { pinnedApiIds: string[]; globalLimit: number },
  options: {
    embed?: EmbedQuery;
    beforeSpend?: () => Promise<void>;
  } = {},
) {
  const { config, embedding } = await resolveQueryEmbedding(
    query,
    options.embed,
    { prisma, beforeSpend: options.beforeSpend },
  );
  const [pinned, global] = await Promise.all([
    searchPinnedDossiersByEmbedding(prisma, config, embedding, pinnedApiIds),
    globalLimit > 0
      ? searchDossiersByEmbedding(prisma, config, embedding, globalLimit)
      : Promise.resolve([]),
  ]);
  return {
    pinned,
    global,
    enrichPages: (dossiers: ReturnType<typeof buildDossiers>) =>
      enrichMissingPages(prisma, config, embedding, dossiers),
  };
}
