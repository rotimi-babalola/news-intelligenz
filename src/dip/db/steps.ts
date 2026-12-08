import type { Prisma } from "../../generated/prisma/client";
import { qualifiedTable } from "../../db";
import type { Client } from "./client";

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

export async function findStepVersions(
  client: Client,
  keys: { stepApiId: string; versionNo: number }[],
) {
  if (!keys.length) return new Map<string, { snapshot: Prisma.JsonValue }>();
  const rows = (await client.$queryRawUnsafe(
    `SELECT v.step_id AS "stepApiId",
            v.version_no AS "versionNo",
            v.snapshot
     FROM unnest($1::text[], $2::int[]) AS k(step_id, version_no)
     JOIN ${qualifiedTable("proceeding_step_versions")} v
       ON v.step_id = k.step_id AND v.version_no = k.version_no`,
    keys.map((item) => item.stepApiId),
    keys.map((item) => item.versionNo),
  )) as {
    stepApiId: string;
    versionNo: number;
    snapshot: Prisma.JsonValue;
  }[];
  return new Map(
    rows.map((row) => [
      `${row.stepApiId}\0${row.versionNo}`,
      { snapshot: row.snapshot },
    ]),
  );
}

export function createStepVersion(
  client: Client,
  data: Prisma.ProceedingStepVersionUncheckedCreateInput,
) {
  return client.proceedingStepVersion.create({ data });
}

export async function findStepsWithLatestVersion(
  client: Client,
  apiIds: string[],
) {
  if (!apiIds.length)
    return new Map<
      string,
      {
        latestVersionNo: number;
        version: { versionNo: number; contentHash: string | null } | null;
      }
    >();
  const uniqueIds = [...new Set(apiIds)];
  const rows = (await client.$queryRawUnsafe(
    `SELECT s.api_id AS "apiId",
            s.latest_version_no AS "latestVersionNo",
            v.version_no AS "versionNo",
            v.content_hash AS "contentHash"
     FROM ${qualifiedTable("proceeding_steps")} s
     LEFT JOIN LATERAL (
       SELECT version_no, content_hash
       FROM ${qualifiedTable("proceeding_step_versions")}
       WHERE step_id = s.api_id
       ORDER BY version_no DESC
       LIMIT 1
     ) v ON true
     WHERE s.api_id = ANY($1::text[])`,
    uniqueIds,
  )) as {
    apiId: string;
    latestVersionNo: number;
    versionNo: number | null;
    contentHash: string | null;
  }[];
  return new Map(
    rows.map((row) => [
      row.apiId,
      {
        latestVersionNo: row.latestVersionNo,
        version:
          row.versionNo !== null
            ? { versionNo: row.versionNo, contentHash: row.contentHash }
            : null,
      },
    ]),
  );
}

export function createSteps(
  client: Client,
  data: Prisma.ProceedingStepUncheckedCreateInput[],
) {
  if (!data.length) return Promise.resolve({ count: 0 });
  return client.proceedingStep.createMany({ data, skipDuplicates: true });
}

export function createStepVersions(
  client: Client,
  data: Prisma.ProceedingStepVersionUncheckedCreateInput[],
) {
  if (!data.length) return Promise.resolve({ count: 0 });
  return client.proceedingStepVersion.createMany({ data });
}

export function updateSteps(
  client: Client,
  rows: {
    apiId: string;
    proceedingApiId: string;
    institution: string;
    stepLabel: string;
    title: string;
    documentType: string;
    documentDate: Date | null;
    sourceUpdatedAt: Date;
    metadata: Prisma.InputJsonValue;
    lastObservedAt: Date;
    latestVersionNo?: number;
  }[],
) {
  if (!rows.length) return Promise.resolve(0);
  // Keep the latest fields per apiId while preserving the highest
  // latestVersionNo so a trailing "unchanged" duplicate never erases an
  // earlier version bump in the same batch.
  const deduped = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const previous = deduped.get(row.apiId);
    const latestVersionNo =
      previous?.latestVersionNo !== undefined &&
      row.latestVersionNo !== undefined
        ? Math.max(previous.latestVersionNo, row.latestVersionNo)
        : (row.latestVersionNo ?? previous?.latestVersionNo);
    deduped.set(row.apiId, {
      ...row,
      ...(latestVersionNo !== undefined ? { latestVersionNo } : {}),
    });
  }
  const items = [...deduped.values()];
  return client.$executeRawUnsafe(
    `UPDATE ${qualifiedTable("proceeding_steps")} AS s
     SET proceeding_id = t.proceeding_id,
         institution = t.institution,
         step_label = t.step_label,
         title = t.title,
         document_type = t.document_type,
         document_date = t.document_date,
         source_updated_at = t.source_updated_at,
         metadata = t.metadata::jsonb,
         last_observed_at = t.last_observed_at,
         latest_version_no = COALESCE(t.latest_version_no, s.latest_version_no)
     FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
       $6::text[], $7::date[], $8::timestamptz[], $9::text[], $10::timestamptz[], $11::int[]
     ) AS t(api_id, proceeding_id, institution, step_label, title,
            document_type, document_date, source_updated_at, metadata, last_observed_at, latest_version_no)
     WHERE s.api_id = t.api_id`,
    items.map((item) => item.apiId),
    items.map((item) => item.proceedingApiId),
    items.map((item) => item.institution),
    items.map((item) => item.stepLabel),
    items.map((item) => item.title),
    items.map((item) => item.documentType),
    items.map((item) => item.documentDate),
    items.map((item) => item.sourceUpdatedAt),
    items.map((item) => JSON.stringify(item.metadata)),
    items.map((item) => item.lastObservedAt),
    items.map((item) => item.latestVersionNo ?? null),
  );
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
