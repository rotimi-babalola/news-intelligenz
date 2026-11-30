import { PROCESS_DOCUMENT } from "../dip/constants";
import { processNextDocument } from "../dip/documents/process";
import { processNextDipEmbedding } from "../dip/jobs/embedding";
import { embeddingConfig } from "../dip/search/embedding";
import { database } from "../db";
import { drainJobs, finalizeRunIfSettled } from "../import/service";
import { retryExhausted } from "../jobs/index";
import { findRunOrThrow } from "../run.repository";

// Operator action for an exhausted job: retry it deliberately, run the one
// unit of work it represents, then settle its run. Unknown or ineligible ids
// fail soft and leave a log line, like the old admin action.
export async function retryJob(jobId: string) {
  const prisma = database();
  try {
    if (!jobId) throw new Error("Missing job id");
    const job = await prisma.processingJob.findUniqueOrThrow({
      where: { id: jobId, status: "exhausted" },
    });
    if (
      job.sourceKind === "dip_endpoint" &&
      job.operation !== PROCESS_DOCUMENT
    ) {
      const configuredIndex = embeddingConfig().indexId;
      const model =
        typeof job.payload === "object" &&
        job.payload !== null &&
        !Array.isArray(job.payload)
          ? job.payload.model
          : undefined;
      if (model !== undefined && model !== configuredIndex) {
        const message = `Job requires embedding index ${String(model)}; configured index is ${configuredIndex}`;
        await prisma.processingJob.update({
          where: { id: jobId, status: "exhausted" },
          data: { lastError: message },
        });
        throw new Error(message);
      }
    }
    const retried = await retryExhausted(prisma, jobId);
    if (retried.operation === PROCESS_DOCUMENT) {
      await processNextDocument(prisma, "operator-retry", {
        jobId: retried.id,
      });
      return;
    }
    if (retried.sourceKind === "dip_endpoint") {
      await processNextDipEmbedding(prisma, "operator-retry", {
        jobId: retried.id,
      });
      return;
    }
    await drainJobs(prisma, "operator-retry", { runId: retried.runId });
    const run = await findRunOrThrow(prisma, retried.runId);
    await finalizeRunIfSettled(prisma, retried.runId, run.error);
  } catch (error) {
    console.error(
      "Job retry failed:",
      error instanceof Error ? error.message : "Unknown error",
    );
  } finally {
    await prisma.$disconnect();
  }
}
