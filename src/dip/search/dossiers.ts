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
  { enrichPages = true }: { enrichPages?: boolean } = {},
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
  const dossiers = buildDossiers(
    hits,
    await getProceedings(prisma, ids),
    limit,
  );
  return enrichPages
    ? enrichMissingPages(prisma, config, embedding, dossiers)
    : dossiers;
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
  const dossiers = buildPinnedDossiers(uniqueIds, hits, timelines);
  return enrichMissingPages(prisma, config, embedding, dossiers);
}

export async function searchProceedingDossiers(
  prisma: PrismaClient,
  query: string,
  limit: number,
  options: { embed?: EmbedQuery } = {},
) {
  const { config, embedding } = await resolveQueryEmbedding(
    query,
    options.embed,
  );
  return searchDossiersByEmbedding(prisma, config, embedding, limit);
}

// Embeds a follow-up question once, then searches both inside the pinned
// proceeding(s) and across the global corpus so switch detection and pinned
// evidence retrieval share one vector.
export async function searchFollowUpDossiers(
  prisma: PrismaClient,
  query: string,
  {
    pinnedApiIds,
    globalLimit,
  }: { pinnedApiIds: string[]; globalLimit: number },
  options: { embed?: EmbedQuery } = {},
) {
  const { config, embedding } = await resolveQueryEmbedding(
    query,
    options.embed,
  );
  const [pinned, global] = await Promise.all([
    searchPinnedDossiersByEmbedding(prisma, config, embedding, pinnedApiIds),
    // Switch detection only inspects global candidate metadata and strongest
    // evidence, never document pages, so skip page enrichment on global results.
    globalLimit > 0
      ? searchDossiersByEmbedding(prisma, config, embedding, globalLimit, {
          enrichPages: false,
        })
      : Promise.resolve([]),
  ]);
  return { pinned, global };
}
