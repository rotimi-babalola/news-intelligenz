export function trimAtWord(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const slice = text.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut =
    lastSpace >= Math.floor(maxLength * 0.55)
      ? slice.slice(0, lastSpace)
      : slice;
  return `${cut.replace(/[,;:\-–—\s]+$/, "").trimEnd()}…`;
}

export function cleanSummaryText(
  value: unknown,
  maxLength: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimAtWord(trimmed, maxLength);
}
