import type { Prisma } from "../../generated/prisma/client";
import type { Client } from "./client";

export function findStep(client: Client, apiId: string) {
  return client.proceedingStep.findUnique({ where: { apiId } });
}

export const stepTimelineInclude = {
  versions: { orderBy: { versionNo: "desc" }, take: 1 },
  documentReference: true,
} satisfies Prisma.ProceedingStepInclude;

export function findStepForTimeline(client: Client, apiId: string) {
  return client.proceedingStep.findUnique({
    where: { apiId },
    include: stepTimelineInclude,
  });
}

export function latestStepVersion(client: Client, stepApiId: string) {
  return client.proceedingStepVersion.findFirst({
    where: { stepApiId },
    orderBy: { versionNo: "desc" },
  });
}

export function findStepVersion(
  client: Client,
  stepApiId: string,
  versionNo: number,
) {
  return client.proceedingStepVersion.findUnique({
    where: { stepApiId_versionNo: { stepApiId, versionNo } },
  });
}

export function createStep(
  client: Client,
  data: Prisma.ProceedingStepUncheckedCreateInput,
) {
  return client.proceedingStep.create({ data });
}

export function updateStep(
  client: Client,
  apiId: string,
  data: Prisma.ProceedingStepUncheckedUpdateInput,
) {
  return client.proceedingStep.update({ where: { apiId }, data });
}

export function createStepVersion(
  client: Client,
  data: Prisma.ProceedingStepVersionUncheckedCreateInput,
) {
  return client.proceedingStepVersion.create({ data });
}

export function countStepVersionsForRun(client: Client, runId: string) {
  return client.proceedingStepVersion.count({ where: { runId } });
}

export function listStepsPage(
  client: Client,
  options: { cursor?: string; take: number },
) {
  return client.proceedingStep.findMany({
    select: { apiId: true, latestVersionNo: true },
    orderBy: { apiId: "asc" },
    take: options.take,
    ...(options.cursor ? { cursor: { apiId: options.cursor }, skip: 1 } : {}),
  });
}
