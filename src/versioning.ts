export type VersionOutcome = {
  created: boolean;
  versionAdded: boolean;
  duplicate: boolean;
};

// Prisma's unique-violation code, used to resolve concurrent version writes.
function isUniqueViolation(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: string }).code === "P2002"
  );
}

// Shared versioning seam: a caller supplies the record writes and the atomic
// version insert; this decides whether the content is new, unchanged, or lost
// a concurrent race to an identical version.
export async function captureVersion(
  known: boolean,
  latest: { versionNo: number; contentHash: string } | null,
  hash: string,
  work: {
    createRecord: () => Promise<unknown>;
    createVersion: (versionNo: number) => Promise<unknown>;
    latestVersion: () => Promise<{
      versionNo: number;
      contentHash: string;
    } | null>;
    updateRecord: (versionNo?: number) => Promise<unknown>;
    afterVersion: (versionNo: number) => Promise<unknown>;
  },
): Promise<VersionOutcome> {
  if (!known) {
    await work.createRecord();
    await work.createVersion(1);
    await work.afterVersion(1);
    return { created: true, versionAdded: true, duplicate: false };
  }
  if (latest?.contentHash === hash) {
    await work.updateRecord();
    return { created: false, versionAdded: false, duplicate: false };
  }
  const versionNo = (latest?.versionNo ?? 0) + 1;
  try {
    await work.createVersion(versionNo);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const current = await work.latestVersion();
    if (!current || current.contentHash !== hash) throw error;
    await work.updateRecord();
    return { created: false, versionAdded: false, duplicate: true };
  }
  await work.updateRecord(versionNo);
  await work.afterVersion(versionNo);
  return { created: false, versionAdded: true, duplicate: false };
}
