import { database } from "../src/db.js";
import { getDocumentPages } from "../src/dip/documents/pages.js";
import { generateProceedingBrief } from "../src/dip/explain/index.js";
import { searchProceedingDossiers } from "../src/dip/search/dossiers.js";

// Operator brief test without the /admin UI:
//   pnpm test:brief "Welche Vorhaben sollen die Baukosten senken?" [apiId]
// Without an apiId it prints the top candidates so the second run can pin one.
const [questionArg, apiIdArg] = process.argv.slice(2);
const question = (questionArg ?? process.env.BRIEF_QUESTION ?? "").trim();
const apiId = apiIdArg?.trim() || undefined;

if (!question || question.length > 1000) {
  console.error(
    'Usage: pnpm test:brief "question of up to 1,000 characters" [apiId]',
  );
  process.exit(1);
}
if (apiId !== undefined && !/^\d+$/.test(apiId)) {
  console.error("apiId must be numeric.");
  process.exit(1);
}

const prisma = database();
try {
  const dossiers = await searchProceedingDossiers(prisma, question, 20);
  if (!dossiers.length) {
    console.error("No proceeding matched this question.");
    process.exitCode = 1;
  } else if (!apiId) {
    console.log(
      JSON.stringify(
        dossiers.map((item) => ({
          apiId: item.apiId,
          score: item.score,
          title: item.title,
        })),
        null,
        2,
      ),
    );
  } else {
    const dossier = dossiers.find((item) => item.apiId === apiId);
    if (!dossier) {
      console.error(
        "That proceeding was not among the top 20 results. Try a question closer to its title.",
      );
      process.exitCode = 1;
    } else {
      const [en, de, documents] = await Promise.all([
        generateProceedingBrief(prisma, {
          question,
          language: "en",
          dossier,
        }),
        generateProceedingBrief(prisma, {
          question,
          language: "de",
          dossier,
        }),
        Promise.all(
          dossier.steps.flatMap((step) => {
            const document = step.document;
            if (!document) return [];
            return [
              getDocumentPages(prisma, document.referenceId, 1, 1).then(
                (pages) => ({
                  stepId: step.apiId,
                  referenceId: document.referenceId,
                  number: document.number,
                  pdfUrl: document.pdfUrl,
                  status: pages.status,
                  reason:
                    pages.status === "metadata-only"
                      ? (pages.eligibility?.reason ?? null)
                      : null,
                  retrieved: dossier.evidence.some(
                    (hit) =>
                      hit.entity === "dokument" &&
                      hit.document.referenceId === document.referenceId,
                  ),
                }),
              ),
            ];
          }),
        ),
      ]);
      console.log(
        JSON.stringify(
          {
            selected: { apiId: dossier.apiId, title: dossier.title },
            briefs: { en, de },
            documents,
          },
          null,
          2,
        ),
      );
    }
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Brief generation failed.",
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
