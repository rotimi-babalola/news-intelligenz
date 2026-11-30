import { database } from "../db";
import { listDipGaps } from "../dip/db/index";
import { jobCounts, listJobs, type SourceKind } from "../jobs/index";

const NEWS_KINDS: SourceKind[] = ["news_feed", "search_query"];
const DIP_KINDS: SourceKind[] = ["dip_endpoint"];

type JobCounts = Awaited<ReturnType<typeof jobCounts>>;

export type CollectionStatus = {
  newsRuns: number;
  dipRuns: number;
  publications: number;
  newsJobs: JobCounts;
  dipJobs: JobCounts;
  checkpoints: {
    endpoint: string;
    electoralTerm: number;
    updatedThrough: Date | null;
  }[];
  gaps: {
    runId: string;
    endpoint: string;
    electoralTerm: number | null;
    error: string | null;
    startedAt: Date;
  }[];
  exhausted: {
    id: string;
    sourceKind: SourceKind;
    operation: string;
    attempts: number;
    lastError: string | null;
    runId: string;
  }[];
};

export async function getCollectionStatus(): Promise<CollectionStatus> {
  const prisma = database();
  try {
    const [
      newsRuns,
      dipRuns,
      publications,
      newsJobs,
      dipJobs,
      checkpoints,
      gaps,
      exhausted,
    ] = await Promise.all([
      prisma.run.count({ where: { sourceKind: { in: NEWS_KINDS } } }),
      prisma.run.count({ where: { sourceKind: { in: DIP_KINDS } } }),
      prisma.publication.count(),
      jobCounts(prisma, NEWS_KINDS),
      jobCounts(prisma, DIP_KINDS),
      prisma.dipCheckpoint.findMany({
        orderBy: [{ endpoint: "asc" }, { electoralTerm: "asc" }],
      }),
      listDipGaps(prisma, 50),
      listJobs(prisma, "exhausted"),
    ]);
    return {
      newsRuns,
      dipRuns,
      publications,
      newsJobs,
      dipJobs,
      checkpoints: checkpoints.map((checkpoint) => ({
        endpoint: checkpoint.endpoint,
        electoralTerm: checkpoint.electoralTerm,
        updatedThrough: checkpoint.updatedThrough,
      })),
      gaps: gaps.map((gap) => ({
        runId: gap.runId,
        endpoint: gap.endpoint,
        electoralTerm: gap.electoralTerm,
        error: gap.error,
        startedAt: gap.startedAt,
      })),
      exhausted: exhausted.map((job) => ({
        id: job.id,
        sourceKind: job.sourceKind,
        operation: job.operation,
        attempts: job.attempts,
        lastError: job.lastError,
        runId: job.runId,
      })),
    };
  } finally {
    await prisma.$disconnect();
  }
}

const counts = (label: string, value: JobCounts) =>
  `${label}: pending ${value.pending}, retrying ${value.retrying}, exhausted ${value.exhausted}`;

export function formatCollectionStatus(status: CollectionStatus): string {
  const lines = [
    `news: ${status.newsRuns} runs, ${status.publications} publications`,
    `dip: ${status.dipRuns} runs`,
    counts("news jobs", status.newsJobs),
    counts("dip jobs", status.dipJobs),
  ];

  lines.push(`dip checkpoints: ${status.checkpoints.length}`);
  for (const checkpoint of status.checkpoints)
    lines.push(
      `  ${checkpoint.endpoint} term ${checkpoint.electoralTerm}: ${
        checkpoint.updatedThrough?.toISOString() ?? "never"
      }`,
    );

  lines.push(`dip gaps: ${status.gaps.length}`);
  for (const gap of status.gaps)
    lines.push(
      `  ${gap.runId} ${gap.endpoint} term ${gap.electoralTerm ?? "?"}: ${
        gap.error ?? "unknown error"
      } (${gap.startedAt.toISOString()})`,
    );

  const exhaustedTotal = status.newsJobs.exhausted + status.dipJobs.exhausted;
  lines.push(`exhausted jobs: ${exhaustedTotal}`);
  const shown = status.exhausted.slice(0, 10);
  for (const job of shown)
    lines.push(
      `  ${job.id} ${job.sourceKind} ${job.operation} attempts ${job.attempts}: ${
        job.lastError ?? "no error"
      }`,
    );
  if (exhaustedTotal > shown.length)
    lines.push(`  … ${exhaustedTotal - shown.length} more`);

  return lines.join("\n");
}
