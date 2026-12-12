import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { getSourceStep } from "../src/dip/proceedings/source.js";
import type { ProceedingTimeline } from "../src/dip/proceedings/timeline.js";
import type { DossierViewItem } from "../src/reader/dossier.js";
import type { ReaderGroupedAnswer } from "../src/reader/grouped.js";
import {
  buildSourceLanguageHrefs,
  decorateDossierView,
  decorateGroupedAnswer,
  decorateSourceHref,
  parseSourceReturnContext,
} from "../src/reader/source-context.js";
import {
  projectSourceProceedingView,
  projectSourceStepView,
} from "../src/reader/source-views.js";

const date = new Date("2026-10-10T00:00:00.000Z");
const pdfUrl = "https://dserver.bundestag.de/btd/20/068/2006869.pdf";

const proceedingRow = {
  apiId: "1",
  title: "Pflegeunterstützungsgesetz",
  proceedingType: "Bill",
  electoralTerm: 20,
  deliberationState: "In deliberation",
  metadata: { abstract: "A bill about housing grants." },
  documentDate: date,
  sourceUpdatedAt: date,
  firstObservedAt: date,
  lastObservedAt: date,
  latestVersionNo: 1,
  versions: [{ id: "p1", observedAt: date }],
};

test("reader source link decoration preserves citation params and decorates answers and dossiers", () => {
  const context = {
    language: "de" as const,
    question: "Pflege?",
    proceedingApiIds: ["1", "9", "bad-id"],
    all: true,
  };
  assert.equal(
    decorateSourceHref("/source/step/2", context),
    "/source/step/2?l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decorateSourceHref("/source/document/3?page=2&step=2", context),
    "/source/document/3?page=2&step=2&l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decorateSourceHref("https://dserver.bundestag.de/doc.pdf#page=1", context),
    "https://dserver.bundestag.de/doc.pdf#page=1",
  );
  assert.equal(decorateSourceHref("#follow-up", context), "#follow-up");

  const dossier: DossierViewItem = {
    apiId: "1",
    title: "PUEG",
    type: "Gesetzgebung",
    stage: "Verkündet",
    lastActivity: null,
    sourceUrl: "/source/proceeding/1",
    documentUrl: "/source/document/3?step=2",
    steps: [
      {
        apiId: "2",
        label: "1. Beratung",
        title: "Beratung",
        date: null,
        url: "/source/step/2",
        pdfUrl,
      },
    ],
  };
  const decoratedDossier = decorateDossierView(dossier, context);
  assert.equal(
    decoratedDossier.sourceUrl,
    "/source/proceeding/1?l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decoratedDossier.documentUrl,
    "/source/document/3?step=2&l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decoratedDossier.steps[0]?.url,
    "/source/step/2?l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(decoratedDossier.steps[0]?.pdfUrl, pdfUrl);

  const grouped: ReaderGroupedAnswer = {
    language: "de",
    status: "partial",
    matched: 1,
    limitation: null,
    sections: [
      {
        proceeding: {
          apiId: "1",
          title: "PUEG",
          type: "Gesetzgebung",
          deliberationState: null,
          lastActivity: null,
          documentUrl: "/source/document/3?step=2",
        },
        reason: "unprocessed_document",
        answer: {
          language: "de",
          status: "partial",
          shortAnswer: [
            {
              text: "Claim",
              citation: { label: "Schritt", url: "/source/step/2" },
            },
          ],
          unresolved: [
            {
              text: "Open",
              citation: {
                label: "Dokument",
                url: "/source/document/3?page=2&step=2",
              },
            },
          ],
          limitation: null,
        },
      },
    ],
  };
  const decoratedAnswer = decorateGroupedAnswer(grouped, context);
  assert.equal(
    decoratedAnswer.sections[0]?.proceeding.documentUrl,
    "/source/document/3?step=2&l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decoratedAnswer.sections[0]?.answer.shortAnswer?.[0]?.citation.url,
    "/source/step/2?l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    decoratedAnswer.sections[0]?.answer.unresolved?.[0]?.citation.url,
    "/source/document/3?page=2&step=2&l=de&q=Pflege%3F&a=1&p=1&p=9",
  );
});

test("source return context builds /ask return links, language switchers, and cold / fallbacks", () => {
  const fromAsk = parseSourceReturnContext({
    l: "de",
    q: "Pflege?",
    p: ["1", "bad", "9"],
    a: "1",
  });
  assert.equal(fromAsk.language, "de");
  assert.deepEqual(fromAsk.back, {
    kind: "answer",
    href: "/ask?q=Pflege%3F&l=de&a=1&p=1&p=9",
  });
  const langHrefs = buildSourceLanguageHrefs(
    "/source/document/3",
    fromAsk.context,
    { page: 2, step: "2" },
  );
  assert.equal(
    langHrefs.en,
    "/source/document/3?page=2&step=2&l=en&q=Pflege%3F&a=1&p=1&p=9",
  );
  assert.equal(
    langHrefs.de,
    "/source/document/3?page=2&step=2&l=de&q=Pflege%3F&a=1&p=1&p=9",
  );

  const cold = parseSourceReturnContext({});
  assert.equal(cold.language, "en");
  assert.deepEqual(cold.back, { kind: "home", href: "/" });

  const oversized = parseSourceReturnContext({
    l: "fr",
    q: "a".repeat(1001),
  });
  assert.equal(oversized.language, "en");
  assert.deepEqual(oversized.back, { kind: "home", href: "/" });
});

test("step view projection localizes EN/DE metadata, marks German text, and decorates links", async () => {
  const stepWithGermanLabel = {
    apiId: "2",
    proceedingApiId: "1",
    institution: "BT",
    stepLabel: "1. Beratung",
    title: "Entwurf eines Gesetzes zur Pflege",
    documentType: "Drucksache",
    documentDate: date,
    sourceUpdatedAt: date,
    firstObservedAt: date,
    lastObservedAt: date,
    metadata: { text: "Der Gesetzentwurf wurde eingebracht." },
    latestVersionNo: 1,
    versions: [{ id: "s1", observedAt: date }],
    documentReference: {
      stepApiId: "2",
      proceedingApiId: "1",
      referenceId: "3",
      documentNumber: "21/1",
      pdfUrl,
      documentDate: date,
      metadata: { herausgeber: "BT", dokumentart: "Drucksache" },
      observedAt: date,
      step: {
        institution: "BT",
        documentType: "Drucksache",
        stepLabel: "1. Beratung",
        title: "Entwurf eines Gesetzes zur Pflege",
      },
    },
  };
  const makeStepClient = (
    found: typeof stepWithGermanLabel,
    parent: typeof proceedingRow | null,
  ) =>
    ({
      proceedingStep: { findUnique: async () => found },
      proceeding: { findUnique: async () => parent },
    }) as unknown as PrismaClient;

  const view = await getSourceStep(
    makeStepClient(stepWithGermanLabel, proceedingRow),
    "2",
  );
  assert.ok(view);
  const sections = [
    { label: "A.", title: "Problem und Ziel", startPage: 1, endPage: 3 },
  ];
  const enContext = parseSourceReturnContext({
    l: "en",
    q: "Care reform?",
    p: "1",
  }).context;
  const en = projectSourceStepView(view, sections, "en", enContext);
  assert.equal(en.heading.text, "First reading");
  assert.equal(en.heading.lang, undefined);
  assert.equal(en.subtitle, "Pflegeunterstützungsgesetz");
  assert.equal(en.electoralTermText, "20th electoral term");
  assert.equal(en.institutionMeta.text, "German Bundestag");
  assert.equal(en.officialInstitution, "Deutscher Bundestag");
  assert.equal(en.stepText, "Der Gesetzentwurf wurde eingebracht.");
  assert.equal(en.linkedDocument?.number, "21/1");
  assert.equal(en.linkedDocument?.type.text, "Document");
  assert.equal(
    en.linkedDocument?.href,
    "/source/document/3?step=2&l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(
    en.linkedDocument?.sections[0]?.href,
    "/source/document/3?page=1&step=2&l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(en.linkedDocument?.pdfHref, pdfUrl);
  assert.equal(
    en.proceedingHref,
    "/source/proceeding/1?l=en&q=Care+reform%3F&p=1",
  );

  const deContext = parseSourceReturnContext({ l: "de" }).context;
  const de = projectSourceStepView(view, sections, "de", deContext);
  assert.equal(de.heading.text, "1. Beratung");
  assert.equal(de.electoralTermText, "20. Wahlperiode");
  assert.equal(de.institutionMeta.text, "Deutscher Bundestag");
  assert.equal(de.linkedDocument?.type.text, "Drucksache");

  const orphanView = await getSourceStep(
    makeStepClient(
      {
        ...stepWithGermanLabel,
        stepLabel: "Sonderschritt",
        metadata: {},
        documentReference: null,
      } as unknown as typeof stepWithGermanLabel,
      null,
    ),
    "2",
  );
  assert.ok(orphanView);
  const orphan = projectSourceStepView(orphanView, [], "en", enContext);
  assert.equal(orphan.parentMissing, true);
  assert.equal(orphan.heading.text, "Sonderschritt");
  assert.equal(orphan.heading.lang, "de");
  assert.equal(orphan.stepText, null);
  assert.equal(orphan.linkedDocument, null);
  assert.equal(orphan.electoralTermText, null);
});

test("proceeding view projection localizes EN/DE metadata, computes as-of date, numbers steps, and deduplicates documents", () => {
  const timeline: ProceedingTimeline = {
    apiId: "1",
    parentMissing: false,
    proceeding: {
      title: "Pflegeunterstützungs- und -entlastungsgesetz (PUEG)",
      type: "Gesetzgebung",
      electoralTerm: 20,
      deliberationState: "Verkündet",
      summary: "Reform der sozialen Pflegeversicherung.",
      documentDate: "2023-04-05T00:00:00.000Z",
      sourceUpdatedAt: "2023-06-23T00:00:00.000Z",
      firstObservedAt: "2026-10-10T00:00:00.000Z",
      lastObservedAt: "2026-10-10T00:00:00.000Z",
      versionNo: 1,
      versionId: "v-1",
      versionObservedAt: "2026-10-10T00:00:00.000Z",
      sourceUrl: "https://search.dip.bundestag.de/api/v1/vorgang/1",
    },
    steps: [
      {
        apiId: "101",
        institution: "BT",
        label: "Gesetzentwurf der Bundesregierung",
        title: "Entwurf eines Gesetzes zur Pflege",
        text: "Regierungsentwurf eingebracht.",
        documentType: "Drucksache",
        documentDate: "2023-05-05T00:00:00.000Z",
        sourceUpdatedAt: "2023-05-05T00:00:00.000Z",
        firstObservedAt: "2026-10-10T00:00:00.000Z",
        lastObservedAt: "2026-10-10T00:00:00.000Z",
        versionNo: 1,
        versionId: "sv-1",
        versionObservedAt: "2026-10-10T00:00:00.000Z",
        sourceUrl:
          "https://search.dip.bundestag.de/api/v1/vorgangsposition/101",
        document: {
          referenceId: "201",
          number: "20/6869",
          drucksachetyp: "Gesetzentwurf",
          date: "2023-05-05T00:00:00.000Z",
          pdfUrl,
          metadata: { drucksachetyp: "Gesetzentwurf" },
          observedAt: "2026-10-10T00:00:00.000Z",
        },
      },
      {
        apiId: "102",
        institution: "BT",
        label: "1. Beratung",
        title: "Erste Beratung im Plenum",
        text: null,
        documentType: "Drucksache",
        documentDate: "2023-05-11T00:00:00.000Z",
        sourceUpdatedAt: "2023-05-11T00:00:00.000Z",
        firstObservedAt: "2026-10-10T00:00:00.000Z",
        lastObservedAt: "2026-10-10T00:00:00.000Z",
        versionNo: 1,
        versionId: "sv-2",
        versionObservedAt: "2026-10-10T00:00:00.000Z",
        sourceUrl:
          "https://search.dip.bundestag.de/api/v1/vorgangsposition/102",
        document: {
          referenceId: "201",
          number: "20/6869",
          drucksachetyp: "Gesetzentwurf",
          date: "2023-05-05T00:00:00.000Z",
          pdfUrl,
          metadata: { drucksachetyp: "Gesetzentwurf" },
          observedAt: "2026-10-10T00:00:00.000Z",
        },
      },
      {
        apiId: "103",
        institution: "BR",
        label: "2. Durchgang",
        title: "Zustimmung des Bundesrates",
        text: "Der Bundesrat hat zugestimmt.",
        documentType: "Plenarprotokoll",
        documentDate: "2023-06-16T00:00:00.000Z",
        sourceUpdatedAt: "2023-06-16T00:00:00.000Z",
        firstObservedAt: "2026-10-10T00:00:00.000Z",
        lastObservedAt: "2026-10-10T00:00:00.000Z",
        versionNo: 1,
        versionId: "sv-3",
        versionObservedAt: "2026-10-10T00:00:00.000Z",
        sourceUrl:
          "https://search.dip.bundestag.de/api/v1/vorgangsposition/103",
        document: {
          referenceId: "202",
          number: "1034",
          drucksachetyp: null,
          date: "2023-06-16T00:00:00.000Z",
          pdfUrl: "http://insecure.example.org/doc.pdf",
          metadata: {},
          observedAt: "2026-10-10T00:00:00.000Z",
        },
      },
    ],
  };

  const enContext = parseSourceReturnContext({
    l: "en",
    q: "Care reform?",
    p: "1",
  }).context;
  const en = projectSourceProceedingView(timeline, "en", enContext);
  assert.equal(en.title, "Pflegeunterstützungs- und -entlastungsgesetz (PUEG)");
  assert.equal(en.type?.text, "Legislation");
  assert.equal(en.deliberationState?.text, "Promulgated");
  assert.equal(en.electoralTermNumber, 20);
  assert.equal(en.electoralTermText, "20th electoral term");
  assert.equal(en.summary, "Reform der sozialen Pflegeversicherung.");
  assert.equal(en.evidenceAsOf, "16 June 2023");
  assert.deepEqual(en.institutions, ["Deutscher Bundestag", "Bundesrat"]);
  assert.equal(en.steps.length, 3);
  assert.equal(en.steps[0]?.number, "01");
  assert.equal(en.steps[0]?.label.text, "Government bill");
  assert.equal(en.steps[0]?.href, "/source/step/101?l=en&q=Care+reform%3F&p=1");
  assert.equal(en.steps[2]?.number, "03");
  assert.equal(en.steps[2]?.label.text, "Second passage");
  assert.equal(en.documents.length, 2);
  assert.equal(en.documents[0]?.referenceId, "201");
  assert.equal(en.documents[0]?.type.text, "Bill");
  assert.equal(
    en.documents[0]?.href,
    "/source/document/201?step=101&l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(en.documents[1]?.referenceId, "202");
  assert.equal(en.documents[1]?.type.text, "Plenary protocol");
  assert.equal(en.documents[1]?.pdfHref, null);
  assert.equal(en.latestPdfHref, pdfUrl);
  assert.equal(en.latestPdfHost, "dserver.bundestag.de");

  const deContext = parseSourceReturnContext({ l: "de" }).context;
  const de = projectSourceProceedingView(timeline, "de", deContext);
  assert.equal(de.type?.text, "Gesetzgebung");
  assert.equal(de.deliberationState?.text, "Verkündet");
  assert.equal(de.electoralTermText, "20. Wahlperiode");
  assert.equal(de.evidenceAsOf, "16. Juni 2023");
  assert.equal(de.steps[0]?.label.text, "Gesetzentwurf der Bundesregierung");

  const orphan = projectSourceProceedingView(
    {
      apiId: "99",
      parentMissing: true,
      proceeding: null,
      steps: [],
    },
    "en",
    enContext,
  );
  assert.equal(orphan.parentMissing, true);
  assert.equal(orphan.title, null);
  assert.equal(orphan.evidenceAsOf, null);
  assert.deepEqual(orphan.steps, []);
  assert.deepEqual(orphan.documents, []);

  const proceedingDateFallback = projectSourceProceedingView(
    {
      ...timeline,
      steps: [{ ...timeline.steps[0]!, documentDate: null, document: null }],
    },
    "en",
    enContext,
  );
  assert.equal(proceedingDateFallback.evidenceAsOf, "5 April 2023");
});
