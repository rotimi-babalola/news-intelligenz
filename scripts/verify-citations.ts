import { database } from "../src/db.js";
import { generateProceedingBrief } from "../src/dip/explain/index.js";
import type { BriefLanguage } from "../src/dip/explain/types.js";
import { selectAnswer } from "../src/reader/selection.js";
import { searchProceedingDossiers } from "../src/dip/search/dossiers.js";

// Resolves every citation an answer emits against a running server and checks
// that the quoted evidence is on the page the citation points at.
//   pnpm verify:citations "question" [apiId]
// The page must be running (`pnpm start`) because the source views are routes.
const base = (process.env.ASK_BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);
const [questionArg, apiIdArg, languageArg] = process.argv.slice(2);
const question = (questionArg ?? "").trim();
const apiId = apiIdArg?.trim() || undefined;
const language: BriefLanguage = languageArg === "de" ? "de" : "en";

if (!question) {
  console.error(
    'Usage: pnpm verify:citations "question" [apiId] [en|de]  (server on ASK_BASE_URL)',
  );
  process.exit(1);
}

// The quote is validated against the supplied evidence at generation time; this
// checks the stronger claim, that the cited page carries it. Step evidence is a
// metadata summary (`date | institution | label | title`), not prose, so for a
// step citation the verifiable part is the step title the page also shows. Page
// evidence is page text and is checked verbatim. PDF page text arrives with
// line-end hyphenation, so a hyphen at a line break is joined before comparing.
const normalize = (value: string) =>
  value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/(\p{L})-\s+(\p{Ll})/gu, "$1$2")
    .trim();

const expectedOnPage = (citation: { kind: "step" | "page" }, quote: string) =>
  normalize(
    citation.kind === "step" ? (quote.split(" | ").at(-1) ?? quote) : quote,
  );

const prisma = database();
let failures = 0;
let checked = 0;
try {
  const dossiers = await searchProceedingDossiers(prisma, question, 20);
  const pinned = apiId
    ? (() => {
        const selection = selectAnswer(dossiers, {
          language,
          proceedingApiIds: [apiId],
        });
        return selection.kind === "selected" ? selection.dossiers : null;
      })()
    : dossiers.slice(0, 1);
  if (!pinned?.length) {
    console.error(
      apiId
        ? `Proceeding ${apiId} is not among the top 20 results for this question.`
        : "No proceeding matched this question.",
    );
    process.exit(1);
  }

  for (const dossier of pinned) {
    const brief = await generateProceedingBrief(prisma, {
      question,
      language,
      dossier,
    });
    console.log(`\n${dossier.apiId} · ${dossier.title ?? "(no title)"}`);
    console.log(
      `confidence ${brief.answerConfidence} · ${brief.claims.answer.length} lead, ` +
        `${Object.values(brief.claims).reduce((sum, list) => sum + list.length, 0)} claims`,
    );
    for (const claims of Object.values(brief.claims)) {
      for (const claim of claims) {
        checked++;
        const response = await fetch(`${base}${claim.citation.url}`);
        const body = response.ok ? normalize(await response.text()) : "";
        const found = body.includes(
          expectedOnPage(claim.citation, claim.quote),
        );
        if (!response.ok || !found) {
          failures++;
          console.log(
            `  FAIL ${response.status} ${claim.citation.url}${found ? "" : " (quote not on page)"}`,
          );
        }
      }
    }
  }
} finally {
  await prisma.$disconnect();
}

const rate = checked ? ((checked - failures) / checked) * 100 : 0;
console.log(
  `\n${checked - failures}/${checked} citations resolve and carry their quote (${rate.toFixed(1)}%)`,
);
if (failures || !checked) process.exitCode = 1;
