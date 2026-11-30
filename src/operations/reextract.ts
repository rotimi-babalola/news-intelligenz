import { database } from "../db";
import { fetchArticleHtml } from "../extract/index";
import { extractionJobSpec } from "../import/publication";
import {
  drainJobs,
  EXTRACT_TEXT,
  finalizeRunIfSettled,
  type ArticleFetcher,
} from "../import/service";
import { enqueueJob, manualDedupeKey } from "../jobs/index";
import { findRunOrThrow } from "../run.repository";

// Operator action: add a fresh job to the latest discovery run so earlier
// attempts remain available, then drain only that job.
export async function reextractPublication(
  publicationId: string,
  fetchArticle: ArticleFetcher = fetchArticleHtml,
) {
  const prisma = database();
  try {
    if (!publicationId) throw new Error("Missing publication id");
    const publication = await prisma.publication.findUnique({
      where: { id: publicationId },
    });
    if (!publication) throw new Error("Publication not found");
    const discovery = await prisma.discovery.findFirst({
      where: { publicationId },
      orderBy: [{ discoveredAt: "desc" }],
    });
    if (!discovery) throw new Error("Publication has no discovery run");
    const run = await findRunOrThrow(prisma, discovery.runId);
    const candidate = await prisma.candidate.findFirst({
      where: { runId: run.id, publicationId },
    });
    const job = await enqueueJob(
      prisma,
      extractionJobSpec({
        source: {
          kind: run.sourceKind,
          key: run.feedId,
          scope: run.sourceScope ?? undefined,
        },
        runId: run.id,
        itemIndex: candidate?.itemIndex ?? null,
        publicationId,
        publisher: publication.publisher,
        dedupeKey: manualDedupeKey(
          run.id,
          candidate?.itemIndex ?? null,
          EXTRACT_TEXT,
        ),
      }),
    );
    await drainJobs(
      prisma,
      "operator-reextract",
      { jobId: job.id },
      fetchArticle,
    );
    await finalizeRunIfSettled(prisma, run.id, run.error);
  } catch (error) {
    console.error(
      "Publication re-extract failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
  } finally {
    await prisma.$disconnect();
  }
}
