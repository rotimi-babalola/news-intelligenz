// Decide whether /ask should move keyboard focus to its landing heading.
// Focus is moved only when it has fallen through to the document root/body and
// no explicit in-page hash target was requested.
export function shouldFocusAskTarget({
  activeTag,
  hash,
}: {
  activeTag: string | null;
  hash: string;
}): boolean {
  if (hash.length > 1) return false;
  const normalized = activeTag?.toUpperCase() ?? null;
  return normalized === null || normalized === "BODY" || normalized === "HTML";
}
