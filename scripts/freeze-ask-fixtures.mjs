import { mkdir, writeFile } from "node:fs/promises";
import * as prettier from "prettier";
import { database } from "../dist/src/db.js";
import { searchProceedingDossiers } from "../dist/src/dip/search/dossiers.js";
import {
  generateAnswerSummary,
  generateProceedingBrief,
  generateSimpleSummary,
} from "../dist/src/dip/explain/index.js";
import {
  buildAnswerSummaryCatalog,
  shouldSummarizeAnswer,
} from "../dist/src/reader/answer-summary.js";
import { summarizeProceedings } from "../dist/src/reader/ask.js";
import { toDossierView } from "../dist/src/reader/dossier.js";
import { groupedAnswer, toSectionInput } from "../dist/src/reader/grouped.js";
import { selectAnswer } from "../dist/src/reader/selection.js";
import { buildSimpleSummaryProceedings } from "../dist/src/reader/simple-summary.js";

// Freezes the five answer-page fixtures from real generated briefs. Run
// `pnpm build:collect` first: this script imports the compiled modules.
//   node --env-file=.env scripts/freeze-ask-fixtures.mjs
const question =
  "How should electricity grid charges be reorganised from 2029?";
const language = "en";
const outDir = new URL("../fixtures/ask/", import.meta.url);

const specs = [
  {
    name: "unprocessed",
    ids: ["336979"],
    note: "A stored document reference has no fetched page text.",
  },
  {
    name: "missing",
    ids: ["340178"],
    note: "The generator names a requested fact the records do not state.",
  },
  {
    name: "multi",
    ids: ["336979", "340178", "339848"],
    note: "Three pinned proceedings with unprocessed, missing-fact and partial reasons.",
  },
  {
    name: "long",
    ids: ["338366"],
    note: "A real fourteen-step timeline; the card caps the timeline and the section collapses.",
  },
  {
    name: "supported",
    ids: ["339848"],
    note: "Derived from the real 339848 brief: one cited documents claim is copied into unresolved so the supported branch renders. No generated brief reached supported in this sample; see the verification report.",
  },
];

const prisma = database();
try {
  const all = await searchProceedingDossiers(prisma, question, 20);
  await mkdir(outDir, { recursive: true });

  for (const spec of specs) {
    const picked = spec.ids.map((id) => {
      const dossier = all.find((item) => item.apiId === id);
      if (!dossier) throw new Error(`${spec.name}: ${id} not in top 20`);
      return dossier;
    });

    const generated = [];
    for (const dossier of picked) {
      const brief = await generateProceedingBrief(prisma, {
        question,
        language,
        dossier,
      });
      if (spec.name === "supported") {
        const [claim] = brief.claims.documents;
        if (!claim) throw new Error("supported: no documents claim to move");
        brief.claims.documents = brief.claims.documents.slice(1);
        brief.claims.unresolved = [claim];
        brief.answerConfidence = "supported";
        brief.qualification = null;
      }
      generated.push({ dossier, brief });
    }

    const selection = selectAnswer(all, {
      language,
      proceedingApiIds: spec.ids,
    });
    const proceedingsSummary = await summarizeProceedings(prisma, {
      question,
      language,
      dossiers: picked,
    });
    const sectionInputs = generated.map((section) =>
      toSectionInput(section, language),
    );
    const matched = selection.kind === "selected" ? selection.matched : 0;
    const baseAnswer = groupedAnswer(language, sectionInputs, matched);
    let generatedAnswerSummary = null;
    let generatedSimpleSummary = null;
    if (shouldSummarizeAnswer(baseAnswer.sections)) {
      const { sectionRecords } = buildAnswerSummaryCatalog(baseAnswer.sections);
      generatedAnswerSummary = await generateAnswerSummary(prisma, {
        question,
        language,
        dossiers: picked,
        sections: sectionRecords,
      });
      generatedSimpleSummary = await generateSimpleSummary(prisma, {
        question,
        language,
        dossiers: picked,
        proceedings: buildSimpleSummaryProceedings(baseAnswer.sections),
        sections: sectionRecords,
      });
    }
    const fixture = {
      question,
      language,
      matched,
      note: spec.note,
      dossiers: picked.map((dossier) => toDossierView(dossier, language)),
      proceedingsSummary,
      ...(generatedAnswerSummary
        ? { answerSummary: generatedAnswerSummary }
        : {}),
      ...(generatedSimpleSummary
        ? { simpleSummary: generatedSimpleSummary }
        : {}),
      sections: sectionInputs,
    };
    await writeFile(
      new URL(`${spec.name}.json`, outDir),
      await prettier.format(JSON.stringify(fixture), { parser: "json" }),
    );
    const reasons = fixture.sections.map((section) => section.reason);
    console.log(spec.name, reasons.join(","), "matched", fixture.matched);
  }
} finally {
  await prisma.$disconnect();
}
