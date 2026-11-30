type Version = { versionNo: number; contentHash: string | null };

type VersionOutcome = {
  status: "added" | "unchanged" | "duplicate";
  versionNo: number;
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

// Capture only the version. Callers own record creation, metadata updates,
// and follow-up work within their transaction.
export async function captureVersion(
  hash: string,
  work: {
    latestVersion: () => Promise<Version | null>;
    createVersion: (versionNo: number) => Promise<unknown>;
  },
): Promise<VersionOutcome> {
  const latest = await work.latestVersion();
  if (latest?.contentHash === hash)
    return { status: "unchanged", versionNo: latest.versionNo };

  const versionNo = (latest?.versionNo ?? 0) + 1;
  try {
    await work.createVersion(versionNo);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const current = await work.latestVersion();
    if (!current || current.contentHash !== hash) throw error;
    return { status: "duplicate", versionNo: current.versionNo };
  }
  return { status: "added", versionNo };
}
