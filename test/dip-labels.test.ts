import assert from "node:assert/strict";
import { test } from "node:test";
import type { buildBrief } from "../src/dip/explain/brief.js";
import type { Dossier } from "../src/dip/explain/types.js";
import {
  localizeDeliberationState,
  localizeProceedingType,
  localizeStepLabel,
} from "../src/reader/dip-labels.js";
import { toDossierView } from "../src/reader/dossier.js";
import {
  groupedAnswer,
  toReaderProceeding,
  toSectionInput,
} from "../src/reader/grouped.js";

type Brief = ReturnType<typeof buildBrief>;

const sampleDossier = (overrides: Partial<Dossier> = {}): Dossier =>
  ({
    apiId: "339848",
    title: "Reform der Stromnetzentgelte",
    type: "Kleine Anfrage",
    deliberationState: "Beantwortet",
    lastActivity: "2026-10-15T00:00:00.000Z",
    steps: [
      {
        apiId: "700852",
        label: "Kleine Anfrage",
        title: "Kleine Anfrage der Fraktion",
        documentDate: "2026-10-01T00:00:00.000Z",
        document: {
          referenceId: "ref-1",
          pdfUrl: "https://dserver.bundestag.de/btd/21/083/2108303.pdf",
        },
      },
      {
        apiId: "700853",
        label: "",
        title: "Sonderbericht",
        documentDate: "2026-10-02T00:00:00.000Z",
        document: {
          referenceId: "ref-2",
          pdfUrl: "javascript:alert(1)",
        },
      },
    ],
    evidence: [],
    hasDocumentReference: true,
    hasPageEvidence: true,
    ...overrides,
  }) as unknown as Dossier;

test("DIP record values read in English and stay untouched in German", () => {
  assert.deepEqual(localizeProceedingType("Antrag", "en"), { text: "Motion" });
  assert.deepEqual(localizeProceedingType("Antrag", "de"), { text: "Antrag" });
  assert.deepEqual(localizeDeliberationState("Überwiesen", "en"), {
    text: "Referred to committee",
  });
  assert.deepEqual(localizeDeliberationState("Überwiesen", "de"), {
    text: "Überwiesen",
  });
  assert.deepEqual(localizeStepLabel("1. Beratung", "en"), {
    text: "First reading",
  });
  assert.deepEqual(localizeStepLabel("1. Beratung", "de"), {
    text: "1. Beratung",
  });
  assert.deepEqual(localizeStepLabel("Empfehlungen der Ausschüsse", "en"), {
    text: "Committee recommendations",
  });
});

test("only untranslated German values on English pages carry lang=de", () => {
  assert.deepEqual(localizeProceedingType("Unbekannt", "en"), {
    text: "Unbekannt",
    lang: "de",
  });
  assert.deepEqual(localizeProceedingType("Unbekannt", "de"), {
    text: "Unbekannt",
  });
  assert.deepEqual(localizeDeliberationState("Unbekannt", "en"), {
    text: "Unbekannt",
    lang: "de",
  });
  assert.equal(localizeProceedingType(null, "en"), null);
  assert.equal(localizeDeliberationState(null, "en"), null);
  assert.equal(localizeStepLabel("", "en"), null);
});

test("toDossierView projects localized labels, safe links, and uniform step fallbacks", () => {
  const view = toDossierView(
    sampleDossier({ type: null, deliberationState: "Sonderstatus" }),
    "en",
  );
  assert.equal(view.type, null);
  assert.equal(view.typeLang, undefined);
  assert.equal(view.stage, "Sonderstatus");
  assert.equal(view.stageLang, "de");
  assert.equal(view.documentUrl, "/source/document/ref-1?step=700852");
  assert.equal(view.steps[0]?.label, "Minor interpellation");
  assert.equal(view.steps[0]?.labelLang, undefined);
  assert.equal(
    view.steps[0]?.pdfUrl,
    "https://dserver.bundestag.de/btd/21/083/2108303.pdf",
  );
  // Empty step.label falls back to step.title and marks German fallback.
  assert.equal(view.steps[1]?.label, "Sonderbericht");
  assert.equal(view.steps[1]?.labelLang, "de");
  assert.equal(view.steps[1]?.pdfUrl, undefined);
});

test("null proceeding type and empty step labels never tag English fallback copy as German", () => {
  const dossier = sampleDossier({
    type: null,
    steps: [
      {
        apiId: "700852",
        label: "",
        title: "",
        documentDate: "2026-10-01T00:00:00.000Z",
        document: {
          referenceId: "ref-1",
          pdfUrl: "https://dserver.bundestag.de/btd/21/083/2108303.pdf",
        },
      },
    ] as unknown as Dossier["steps"],
  });
  const proceeding = toReaderProceeding(dossier, "en");
  assert.equal(proceeding.type, null);
  assert.equal(proceeding.typeLang, undefined);
  assert.equal(proceeding.documentUrl, "/source/document/ref-1?step=700852");

  const brief: Brief = {
    proceedingApiId: dossier.apiId,
    question: "grid charges",
    language: "en",
    answerConfidence: "supported",
    retrievalRelevance: 0.9,
    missing: [],
    claims: {
      answer: [
        {
          text: "A step occurred.",
          quote: "A step occurred.",
          citation: {
            kind: "step",
            stepId: "700852",
            url: "/source/step/700852",
          },
        },
      ],
      matter: [],
      stage: [],
      steps: [],
      documents: [
        {
          text: "A document states details.",
          quote: "A document states details.",
          citation: {
            kind: "page",
            stepId: "700852",
            referenceId: "ref-1",
            page: 2,
            url: "/source/document/ref-1?page=2",
          },
        },
      ],
      unresolved: [],
    },
    qualification: null,
  };

  const answer = groupedAnswer(
    "en",
    [toSectionInput({ dossier, brief }, "en")],
    1,
  );
  assert.deepEqual(answer.sections[0]?.answer.shortAnswer?.[0]?.citation, {
    label: "Proceeding step",
    url: "/source/step/700852",
  });
  assert.deepEqual(answer.sections[0]?.answer.context?.[0]?.citation, {
    label: "Document, page 2",
    url: "/source/document/ref-1?page=2",
  });
});
