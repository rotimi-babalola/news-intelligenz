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

// Batch version capture: loads latest hashes once, compares in memory, inserts
// new versions in one bulk write, and falls back to per-item captureVersion on
// a concurrent unique-constraint race.
export async function captureVersions<T extends { key: string; hash: string }>(
  items: T[],
  work: {
    latestVersions: () => Promise<Map<string, Version>>;
    createVersions: (
      entries: { item: T; versionNo: number }[],
    ) => Promise<void>;
    latestVersion: (key: string) => Promise<Version | null>;
    createVersion: (item: T, versionNo: number) => Promise<unknown>;
  },
): Promise<Map<T, VersionOutcome>> {
  const outcomes = new Map<T, VersionOutcome>();
  if (!items.length) return outcomes;
  const latest = new Map(await work.latestVersions());
  const toCreate: { item: T; versionNo: number }[] = [];
  for (const item of items) {
    const current = latest.get(item.key) ?? null;
    if (current?.contentHash === item.hash) {
      outcomes.set(item, { status: "unchanged", versionNo: current.versionNo });
      continue;
    }
    const versionNo = (current?.versionNo ?? 0) + 1;
    latest.set(item.key, { versionNo, contentHash: item.hash });
    toCreate.push({ item, versionNo });
  }
  if (!toCreate.length) return outcomes;
  try {
    await work.createVersions(toCreate);
    for (const { item, versionNo } of toCreate) {
      outcomes.set(item, { status: "added", versionNo });
    }
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    for (const { item } of toCreate) {
      const outcome = await captureVersion(item.hash, {
        latestVersion: () => work.latestVersion(item.key),
        createVersion: (versionNo) => work.createVersion(item, versionNo),
      });
      outcomes.set(item, outcome);
    }
  }
  return outcomes;
}
