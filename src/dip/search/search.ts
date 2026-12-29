import {
  assertEmbedding,
  embeddingConfig,
  embeddingInput,
  embedText,
  type EmbeddingConfig,
} from "./embedding";
import { DIP_API_BASE_URL, QUERY_INSTRUCTION } from "../constants";
import {
  findQueryEmbedding,
  saveQueryEmbedding,
  searchDipEmbeddings,
  type DipSearchScope,
} from "../db/index";
import type { PrismaClient } from "../../generated/prisma/client";
import {
  isCurrentDocumentVariant,
  STALE_REVISION_REASON,
} from "../documents/citation";
import { readDocumentExcerpt } from "../documents/excerpts";
import { toSection } from "../documents/sections";

export { QUERY_INSTRUCTION };

export type EmbedQuery = (text: string) => Promise<number[]>;

// Resolves config, embeds the query, and validates vector shape once so
// multi-pass retrieval never re-hashes config or re-validates the same vector.
export async function resolveQueryEmbedding(
  query: string,
  embed?: EmbedQuery,
  options: {
    beforeSpend?: () => Promise<void>;
    prisma?: PrismaClient;
  } = {},
): Promise<{ config: EmbeddingConfig; embedding: number[] }> {
  const config = embeddingConfig();
  let embedding: number[];
  if (embed) {
    await options.beforeSpend?.();
    embedding = await embed(embeddingInput(query, "query", config));
  } else {
    const prisma = options.prisma;
    embedding = await embedText(query, "query", {
      beforeSpend: options.beforeSpend,
      ...(prisma
        ? {
            store: {
              load: (key) => findQueryEmbedding(prisma, key),
              save: (key, vector) => saveQueryEmbedding(prisma, key, vector),
            },
          }
        : {}),
    });
  }
  assertEmbedding(embedding);
  return { config, embedding };
}

export async function searchDipByEmbedding(
  prisma: PrismaClient,
  {
    config,
    embedding,
    limit,
    scope,
  }: {
    config: EmbeddingConfig;
    embedding: number[];
    limit: number;
    scope?: DipSearchScope;
  },
) {
  const rows = await searchDipEmbeddings(prisma, {
    embedding,
    model: config.indexId,
    documentInstruction: config.documentInstruction,
    queryInstruction: config.queryInstruction,
    limit,
    scope,
  });
  return rows.map((row) => {
    const endpoint =
      row.entity === "vorgang" ? "/vorgang" : "/vorgangsposition";
    if (row.entity === "dokument") {
      const stepApiId = row.stepId ?? "";
      const excerpt = !isCurrentDocumentVariant(row.requestedUrl, row.pdfUrl)
        ? {
            status: "metadata-only" as const,
            reason: STALE_REVISION_REASON,
          }
        : readDocumentExcerpt(
            {
              institution: row.institution,
              documentType: row.documentType,
              documentNumber: row.documentNumber,
              pdfUrl: row.pdfUrl,
              metadata: row.referenceMetadata,
            },
            row.pageNo,
            row.passage,
          );
      return {
        entity: row.entity,
        apiId: row.apiId,
        versionNo: row.versionNo,
        score: row.score,
        title: row.documentNumber,
        summary: null,
        stepLabel: null,
        proceedingApiId: row.proceedingApiId,
        page: row.pageNo,
        chunk: row.chunkNo,
        passage: excerpt.status === "excerpt-eligible" ? excerpt.text : null,
        excerpt,
        document: {
          referenceId: row.referenceId ?? row.apiId,
          number: row.documentNumber,
          page: row.pageNo,
          pdfUrl: row.pdfUrl,
          section:
            excerpt.status === "excerpt-eligible"
              ? toSection({
                  label: row.sectionLabel,
                  title: row.sectionTitle,
                  startPage: row.sectionStartPage,
                  endPage: row.sectionEndPage,
                })
              : null,
        },
        source: {
          endpoint,
          apiId: stepApiId,
          url: row.pdfUrl ?? `${DIP_API_BASE_URL}${endpoint}/${stepApiId}`,
        },
      };
    }
    const record = {
      apiId: row.apiId,
      versionNo: row.versionNo,
      score: row.score,
      title: row.title,
      summary: row.summary,
      stepLabel: row.stepLabel,
      proceedingApiId: row.proceedingApiId,
      source: {
        endpoint,
        apiId: row.apiId,
        url: `${DIP_API_BASE_URL}${endpoint}/${row.apiId}`,
      },
    };
    return row.entity === "vorgang"
      ? { entity: "vorgang" as const, ...record }
      : { entity: "vorgangsposition" as const, ...record };
  });
}

export async function searchDip(
  prisma: PrismaClient,
  query: string,
  limit: number,
  options: {
    embed?: EmbedQuery;
    documentProceedingIds?: string[];
  } = {},
) {
  const { config, embedding } = await resolveQueryEmbedding(
    query,
    options.embed,
    { prisma },
  );
  return searchDipByEmbedding(prisma, {
    config,
    embedding,
    limit,
    scope:
      options.documentProceedingIds !== undefined
        ? { kind: "documents", proceedingIds: options.documentProceedingIds }
        : undefined,
  });
}

export type DipHit = Awaited<ReturnType<typeof searchDip>>[number];
