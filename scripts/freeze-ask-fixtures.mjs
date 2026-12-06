import { mkdir, writeFile } from "node:fs/promises";
import * as prettier from "prettier";
import { database } from "../dist/src/db.js";
import {
  isSafePdfUrl,
  sourceDocumentUrl,
} from "../dist/src/dip/documents/source.js";
import { searchProceedingDossiers } from "../dist/src/dip/search/dossiers.js";
import { generateProceedingBrief } from "../dist/src/dip/explain/index.js";
import {
  sourceProceedingUrl,
  sourceStepUrl,
} from "../dist/src/dip/proceedings/source.js";
import { selectAnswer } from "../dist/src/reader/selection.js";
import { toSectionInput } from "../dist/src/reader/grouped.js";
import {
  deliberationStateLabel,
  isDeliberationStateTranslated,
  isProceedingTypeTranslated,
  isStepLabelTranslated,
  proceedingTypeLabel,
  stepLabelText,
} from "../dist/src/reader/dip-labels.js";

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

function dossierView(dossier) {
  const documentStep = dossier.steps.find((step) => step.document !== null);
  return {
    apiId: dossier.apiId,
    title: dossier.title,
    type: proceedingTypeLabel(dossier.type, language),
    typeLang: isProceedingTypeTranslated(dossier.type, language)
      ? undefined
      : "de",
    stage: deliberationStateLabel(dossier.deliberationState, language),
    stageLang:
      dossier.deliberationState &&
      !isDeliberationStateTranslated(dossier.deliberationState, language)
        ? "de"
        : undefined,
    lastActivity: dossier.lastActivity,
    sourceUrl: sourceProceedingUrl(dossier.apiId),
    documentUrl: documentStep?.document
      ? sourceDocumentUrl(documentStep.document.referenceId, {
          stepId: documentStep.apiId,
        })
      : undefined,
    steps: dossier.steps.map((step) => {
      const pdfUrl = step.document?.pdfUrl ?? null;
      return {
        apiId: step.apiId,
        label: stepLabelText(step.label, language) ?? step.label,
        labelTranslated: isStepLabelTranslated(step.label, language),
        title: step.title,
        date: step.documentDate,
        url: sourceStepUrl(step.apiId),
        pdfUrl: isSafePdfUrl(pdfUrl) ? pdfUrl : undefined,
      };
    }),
  };
}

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
    const fixture = {
      question,
      language,
      matched: selection.kind === "selected" ? selection.matched : 0,
      note: spec.note,
      dossiers: picked.map(dossierView),
      sections: generated.map((section) => toSectionInput(section, language)),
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
