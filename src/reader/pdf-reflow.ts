import { readHeading } from "../dip/documents/headings";

const GERMAN_HYPHEN_CONJUNCTIONS = new Set([
  "und",
  "oder",
  "sowie",
  "bzw",
  "wie",
  "als",
  "bis",
  "noch",
]);

const NON_TERMINAL_ABBR =
  /\b(?:z\.\s*B|u\.\s*a|d\.\s*h|o\.\s*Ä|u\.\s*U|i\.\s*d\.\s*R|i\.\s*S\.\s*d|sog|bzw|vgl|Abs|Art|Nr|Satz|Kap|Buchst|lit|Dr|Prof|Hr|Fr|ca|etc|usw|Mio|Mrd|Bio|inkl|zzgl|ggf|evtl|insb|max|min|Tel|Str|\d{1,2})\.$/u;

const STANDALONE_MARKER =
  /^(?:\d{1,3}\.|[a-z]{1,2}\)|\(\d{1,3}\)|\([a-z]{1,2}\)|[-–•])$/iu;

const BLOCK_OPENER =
  /^(?:„?(?:§+|Artikel|Art\.|Abschnitt|Teil|Kapitel|Unterabschnitt|Anlage)\b|\(\d{1,3}\)\s|\d{1,3}\.\s|[a-z]{1,2}\)\s|[-–•]\s|Drucksache\s+\d|Deutscher Bundestag\b|Bundesrat\b|–\s*\d+\s*–|-\s*\d+\s*-|\((?:Beifall|Heiterkeit|Zuruf|Zurufe|Lachen|Widerspruch)\b)/u;

type NormalizedLine = {
  text: string;
  forcedStart: boolean;
};

function normalizeLine(line: string): string {
  return line
    .replace(/[\t\u00a0\u2000-\u200b]+/g, " ")
    .replace(/\u00ad$/g, "-")
    .replace(/\u00ad/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

function mergeStandaloneMarkers(lines: string[]): NormalizedLine[] {
  const merged: NormalizedLine[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i]!;
    const next = lines[i + 1];
    if (
      cur &&
      STANDALONE_MARKER.test(cur) &&
      next &&
      !STANDALONE_MARKER.test(next)
    ) {
      merged.push({ text: `${cur} ${next}`, forcedStart: true });
      i += 1;
    } else {
      merged.push({ text: cur, forcedStart: false });
    }
  }
  return merged;
}

function computeWrapThreshold(lines: NormalizedLine[]): number {
  const proseLens = lines
    .map((line) => line.text.length)
    .filter((len) => len >= 40)
    .sort((a, b) => a - b);
  const refWidth = proseLens.length
    ? proseLens[Math.floor(proseLens.length * 0.85)]!
    : 0;
  return refWidth ? Math.max(36, Math.floor(refWidth * 0.72)) : Infinity;
}

function hasUnclosedStageDirection(text: string): boolean {
  return text.startsWith("(") && !text.includes(")");
}

function isWrappedUrlBreak(current: string, next: string): boolean {
  const lastToken = current.slice(current.lastIndexOf(" ") + 1);
  if (!/^\(?(?:https?:\/\/|www\.)/i.test(lastToken)) return false;
  if (/[),;]$/.test(lastToken)) return false;
  const firstToken = next.split(" ", 1)[0] ?? "";
  return (
    /^[\w./?&=%#+-]+[).,;:]*$/.test(firstToken) && /[./?&=)]/.test(firstToken)
  );
}

function joinWrappedLine(current: string, next: string): string {
  if (/[\p{L}]-$/u.test(current)) {
    const firstWord = /^([\p{L}]+)/u.exec(next)?.[1];
    if (firstWord && GERMAN_HYPHEN_CONJUNCTIONS.has(firstWord.toLowerCase())) {
      return `${current} ${next}`;
    }
    if (firstWord && /^\p{Ll}/u.test(firstWord)) {
      return `${current.slice(0, -1)}${next}`;
    }
    return `${current}${next}`;
  }
  if (isWrappedUrlBreak(current, next)) {
    return `${current}${next}`;
  }
  return `${current} ${next}`;
}

// PyMuPDF extracts a hard newline at every visual PDF line ending plus
// occasional leading margin spaces. Reflow wrapped prose lines into readable
// paragraphs while preserving structural headings, list items, and German
// hyphenation rules without omitting any text.
export function formatDocumentPageBlocks(rawText: string): string[] {
  const merged = mergeStandaloneMarkers(
    rawText.split(/\r?\n/).map(normalizeLine),
  );
  const wrapThreshold = computeWrapThreshold(merged);

  const blocks: string[] = [];
  let current = "";
  let prevText: string | null = null;
  let sawBlank = false;

  for (const line of merged) {
    if (!line.text) {
      sawBlank = true;
      continue;
    }

    const continuesCurrent =
      prevText !== null &&
      (/[\p{L}]-$/u.test(prevText) ||
        NON_TERMINAL_ABBR.test(prevText) ||
        hasUnclosedStageDirection(current) ||
        isWrappedUrlBreak(current, line.text));
    const prevEndedBlock =
      prevText !== null &&
      !continuesCurrent &&
      (prevText.endsWith(":") || prevText.length < wrapThreshold);

    const startsBlock =
      !current ||
      sawBlank ||
      line.forcedStart ||
      Boolean(readHeading(line.text)) ||
      BLOCK_OPENER.test(line.text) ||
      prevEndedBlock;

    if (startsBlock) {
      if (current) blocks.push(current);
      current = line.text;
    } else {
      current = joinWrappedLine(current, line.text);
    }

    prevText = line.text;
    sawBlank = false;
  }

  if (current) blocks.push(current);
  return blocks;
}
