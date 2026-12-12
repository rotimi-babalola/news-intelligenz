import type { Prisma } from "../../generated/prisma/client";
import { qualifiedTable } from "../../db";
import type { Client } from "./client";
import { stepTimelineInclude } from "./steps";

const proceedingInclude = {
  versions: { orderBy: { versionNo: "desc" }, take: 1 },
} satisfies Prisma.ProceedingInclude;

export function findProceedingForTimeline(client: Client, apiId: string) {
  return client.proceeding.findUnique({
    where: { apiId },
    include: proceedingInclude,
  });
}

export function findProceedingSummary(client: Client, apiId: string) {
  return client.proceeding.findUnique({
    where: { apiId },
    select: { title: true, electoralTerm: true },
  });
}

type ProceedingTimelineRow = {
  proceeding: Prisma.ProceedingGetPayload<{
    include: typeof proceedingInclude;
  }> | null;
  steps: Prisma.ProceedingStepGetPayload<{
    include: typeof stepTimelineInclude;
  }>[];
};

export async function readProceedingTimeline(
  client: Client,
  apiId: string,
): Promise<ProceedingTimelineRow> {
  const [proceeding, steps] = await Promise.all([
    findProceedingForTimeline(client, apiId),
    client.proceedingStep.findMany({
      where: { proceedingApiId: apiId },
      include: stepTimelineInclude,
    }),
  ]);
  return { proceeding, steps };
}

// One query per table for a whole result page, so dossier assembly never
// becomes a per-proceeding round trip inside a transaction.
export async function readProceedingTimelines(
  client: Client,
  apiIds: string[],
): Promise<Map<string, ProceedingTimelineRow>> {
  const [proceedings, steps] = await Promise.all([
    client.proceeding.findMany({
      where: { apiId: { in: apiIds } },
      include: proceedingInclude,
    }),
    client.proceedingStep.findMany({
      where: { proceedingApiId: { in: apiIds } },
      include: stepTimelineInclude,
    }),
  ]);
  const rows = new Map<string, ProceedingTimelineRow>(
    apiIds.map((apiId) => [apiId, { proceeding: null, steps: [] }]),
  );
  for (const proceeding of proceedings) {
    const row = rows.get(proceeding.apiId);
    if (row) row.proceeding = proceeding;
  }
  for (const step of steps) rows.get(step.proceedingApiId)?.steps.push(step);
  return rows;
}

export function latestProceedingVersion(
  client: Client,
  proceedingApiId: string,
) {
  return client.proceedingVersion.findFirst({
    where: { proceedingApiId },
    orderBy: { versionNo: "desc" },
  });
}

export async function findProceedingVersions(
  client: Client,
  keys: { proceedingApiId: string; versionNo: number }[],
) {
  if (!keys.length) return new Map<string, { snapshot: Prisma.JsonValue }>();
  const rows = (await client.$queryRawUnsafe(
    `SELECT v.proceeding_id AS "proceedingApiId",
            v.version_no AS "versionNo",
            v.snapshot
     FROM unnest($1::text[], $2::int[]) AS k(proceeding_id, version_no)
     JOIN ${qualifiedTable("proceeding_versions")} v
       ON v.proceeding_id = k.proceeding_id AND v.version_no = k.version_no`,
    keys.map((item) => item.proceedingApiId),
    keys.map((item) => item.versionNo),
  )) as {
    proceedingApiId: string;
    versionNo: number;
    snapshot: Prisma.JsonValue;
  }[];
  return new Map(
    rows.map((row) => [
      `${row.proceedingApiId}\0${row.versionNo}`,
      { snapshot: row.snapshot },
    ]),
  );
}

export function createProceedingVersion(
  client: Client,
  data: Prisma.ProceedingVersionUncheckedCreateInput,
) {
  return client.proceedingVersion.create({ data });
}

export async function findProceedingsWithLatestVersion(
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
    `SELECT p.api_id AS "apiId",
            p.latest_version_no AS "latestVersionNo",
            v.version_no AS "versionNo",
            v.content_hash AS "contentHash"
     FROM ${qualifiedTable("proceedings")} p
     LEFT JOIN LATERAL (
       SELECT version_no, content_hash
       FROM ${qualifiedTable("proceeding_versions")}
       WHERE proceeding_id = p.api_id
       ORDER BY version_no DESC
       LIMIT 1
     ) v ON true
     WHERE p.api_id = ANY($1::text[])`,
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

export function createProceedings(
  client: Client,
  data: Prisma.ProceedingUncheckedCreateInput[],
) {
  if (!data.length) return Promise.resolve({ count: 0 });
  return client.proceeding.createMany({ data, skipDuplicates: true });
}

export function createProceedingVersions(
  client: Client,
  data: Prisma.ProceedingVersionUncheckedCreateInput[],
) {
  if (!data.length) return Promise.resolve({ count: 0 });
  return client.proceedingVersion.createMany({ data });
}

export function updateProceedings(
  client: Client,
  rows: {
    apiId: string;
    title: string;
    proceedingType: string;
    electoralTerm: number;
    deliberationState: string | null;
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
    `UPDATE ${qualifiedTable("proceedings")} AS p
     SET title = t.title,
         proceeding_type = t.proceeding_type,
         electoral_term = t.electoral_term,
         deliberation_state = t.deliberation_state,
         document_date = t.document_date,
         source_updated_at = t.source_updated_at,
         metadata = t.metadata::jsonb,
         last_observed_at = t.last_observed_at,
         latest_version_no = COALESCE(t.latest_version_no, p.latest_version_no)
     FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::int[], $5::text[],
       $6::date[], $7::timestamptz[], $8::text[], $9::timestamptz[], $10::int[]
     ) AS t(api_id, title, proceeding_type, electoral_term, deliberation_state,
            document_date, source_updated_at, metadata, last_observed_at, latest_version_no)
     WHERE p.api_id = t.api_id`,
    items.map((item) => item.apiId),
    items.map((item) => item.title),
    items.map((item) => item.proceedingType),
    items.map((item) => item.electoralTerm),
    items.map((item) => item.deliberationState),
    items.map((item) => item.documentDate),
    items.map((item) => item.sourceUpdatedAt),
    items.map((item) => JSON.stringify(item.metadata)),
    items.map((item) => item.lastObservedAt),
    items.map((item) => item.latestVersionNo ?? null),
  );
}

export function countProceedingsByTerm(client: Client, electoralTerm: number) {
  return client.proceeding.count({ where: { electoralTerm } });
}

// Capped step collection follows the stored proceeding set; a stable order
// keeps the request sequence reproducible across runs.
export function listProceedingApiIdsByTerm(
  client: Client,
  electoralTerm: number,
) {
  return client.proceeding.findMany({
    where: { electoralTerm },
    select: { apiId: true },
    orderBy: { apiId: "asc" },
  });
}

export function countProceedingVersionsForRun(client: Client, runId: string) {
  return client.proceedingVersion.count({ where: { runId } });
}

export function listExistingProceedingApiIds(client: Client, apiIds: string[]) {
  return client.proceeding.findMany({
    where: { apiId: { in: apiIds } },
    select: { apiId: true },
  });
}

export function listProceedingsPage(
  client: Client,
  options: { cursor?: string; take: number },
) {
  return client.proceeding.findMany({
    select: { apiId: true, latestVersionNo: true },
    orderBy: { apiId: "asc" },
    take: options.take,
    ...(options.cursor ? { cursor: { apiId: options.cursor }, skip: 1 } : {}),
  });
}
