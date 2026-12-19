import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { getSourceDocumentPage } from "../src/dip/documents/source.js";
import { getSourceStep } from "../src/dip/proceedings/source.js";
import type { ProceedingTimeline } from "../src/dip/proceedings/timeline.js";
import type { DossierViewItem } from "../src/reader/dossier.js";
import type { ReaderGroupedAnswer } from "../src/reader/grouped.js";
import {
  buildAskHref,
  buildSourceLanguageHrefs,
  decorateDossierView,
  decorateGroupedAnswer,
  decorateSourceHref,
  parseSourceReturnContext,
} from "../src/reader/source-context.js";
import { projectSourceDocumentView } from "../src/reader/source-document.js";
import {
  projectSourceProceedingView,
  projectSourceStepView,
} from "../src/reader/source-views.js";

const date = new Date("2026-10-10T00:00:00.000Z");
const pdfUrl = "https://dserver.bundestag.de/btd/20/068/2006869.pdf";

const enrichedReference = {
  stepApiId: "2",
  proceedingApiId: "1",
  referenceId: "3",
  documentNumber: "20/6869",
  pdfUrl,
  documentDate: date,
  metadata: {
    herausgeber: "BT",
    dokumentart: "Drucksache",
    drucksachetyp: "Gesetzentwurf",
  },
  observedAt: date,
  step: {
    institution: "BT",
    documentType: "Drucksache",
    stepLabel: "Gesetzentwurf der Bundesregierung",
    title: "Entwurf eines Gesetzes zur Pflege",
  },
};

const content = {
  id: "content-one",
  referenceId: "3",
  variantNo: 1,
  byteHash: "hash-one",
  byteSize: 100,
  pageCount: 5,
  objectKey: "documents/3/hash-one.pdf",
  bytes: null,
  sourceUrl: pdfUrl,
  requestedUrl: pdfUrl,
  fetchedAt: date,
  isLatest: true,
};

const proceedingRow = {
  apiId: "1",
  title: "Pflegeunterstützungs- und -entlastungsgesetz (PUEG)",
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

function makeDocumentClient({
  contentRow = content,
  pageRow = { contentId: "content-one", pageNo: 2, text: "Housing grants." },
  referenceRow = enrichedReference,
}: {
  contentRow?: typeof content | null;
  pageRow?: { contentId: string; pageNo: number; text: string } | null;
  referenceRow?: typeof enrichedReference | null;
} = {}) {
  return {
    documentReference: {
      findFirst: async () => referenceRow,
      findUnique: async ({ where }: { where: { stepApiId: string } }) =>
        referenceRow?.stepApiId === where.stepApiId ? referenceRow : null,
    },
    documentContent: { findFirst: async () => contentRow },
    documentPage: { findUnique: async () => pageRow },
    documentSection: {
      findMany: async () => [
        {
          contentId: "content-one",
          sectionNo: 1,
          label: "§ 1",
          title: "Grants",
          startPage: 1,
          endPage: 3,
        },
      ],
    },
    proceeding: {
      findUnique: async () => ({
        title: proceedingRow.title,
        electoralTerm: proceedingRow.electoralTerm,
      }),
    },
  } as unknown as PrismaClient;
}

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
              citation: {
                kind: "step",
                label: "Schritt",
                url: "/source/step/2",
              },
            },
          ],
          unresolved: [
            {
              text: "Open",
              citation: {
                kind: "document",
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

test("source return context round-trips m=detailed cleanly, omits m for simple/unknown modes, and decorates simpleSummary links", () => {
  const detailed = parseSourceReturnContext({
    l: "en",
    q: "Grid charges?",
    m: "detailed",
    a: "1",
    p: ["339848"],
  });
  assert.equal(detailed.context.mode, "detailed");
  assert.deepEqual(detailed.back, {
    kind: "answer",
    href: "/ask?q=Grid+charges%3F&l=en&m=detailed&a=1&p=339848",
  });
  const detailedLangHrefs = buildSourceLanguageHrefs(
    "/source/document/291709",
    detailed.context,
    { page: 1, step: "701888" },
  );
  assert.equal(
    detailedLangHrefs.de,
    "/source/document/291709?page=1&step=701888&l=de&q=Grid+charges%3F&m=detailed&a=1&p=339848",
  );

  // Simple and unrecognized modes keep clean URLs without m.
  for (const modeValue of [undefined, "simple", "unknown"]) {
    const simple = parseSourceReturnContext({
      l: "de",
      q: "Netzentgelte?",
      ...(modeValue !== undefined ? { m: modeValue } : {}),
    });
    assert.equal(simple.context.mode, undefined);
    assert.deepEqual(simple.back, {
      kind: "answer",
      href: "/ask?q=Netzentgelte%3F&l=de",
    });
  }

  const groupedWithSimple: ReaderGroupedAnswer = {
    language: "en",
    status: "supported",
    matched: 1,
    limitation: null,
    sections: [],
    simpleSummary: {
      lead: "Regulators proposed new grid charges.",
      leadCitations: [
        {
          kind: "document",
          label: "Minor interpellation, p. 1",
          url: "/source/document/291709?page=1&step=701888",
        },
      ],
      points: [
        {
          text: "Households keep basic and usage prices.",
          citations: [
            {
              kind: "document",
              label: "Minor interpellation, p. 5",
              url: "/source/document/291709?page=5&step=701888",
            },
          ],
        },
      ],
      statusLine: "This was answered in October 2026.",
      statusCitations: [
        { kind: "step", label: "Answer", url: "/source/step/701888" },
      ],
      sources: [
        {
          kind: "document",
          label: "Minor interpellation, p. 1",
          url: "/source/document/291709?page=1&step=701888",
        },
        { kind: "step", label: "Answer", url: "/source/step/701888" },
      ],
      recordCount: 1,
    },
  };

  const decoratedSimple = decorateGroupedAnswer(groupedWithSimple, {
    language: "en",
    question: "Grid charges?",
  });
  assert.equal(
    decoratedSimple.simpleSummary?.leadCitations?.[0]?.url,
    "/source/document/291709?page=1&step=701888&l=en&q=Grid+charges%3F",
  );
  assert.equal(
    decoratedSimple.simpleSummary?.points[0]?.citations[0]?.url,
    "/source/document/291709?page=5&step=701888&l=en&q=Grid+charges%3F",
  );
  assert.equal(
    decoratedSimple.simpleSummary?.statusCitations?.[0]?.url,
    "/source/step/701888?l=en&q=Grid+charges%3F",
  );
  assert.equal(
    decoratedSimple.simpleSummary?.sources[0]?.url,
    "/source/document/291709?page=1&step=701888&l=en&q=Grid+charges%3F",
  );
});

test("buildAskHref omits m for Simple mode and encodes Detailed, retry, all, and repeated p params", () => {
  assert.equal(
    buildAskHref({
      question: "Grid charges?",
      language: "en",
      mode: "simple",
    }),
    "/ask?q=Grid+charges%3F&l=en",
  );
  assert.equal(
    buildAskHref({
      question: "Grid charges?",
      language: "de",
      mode: "detailed",
      retry: true,
      all: true,
      proceedingApiIds: ["339848", "340178"],
    }),
    "/ask?q=Grid+charges%3F&l=de&m=detailed&r=1&a=1&p=339848&p=340178",
  );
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
      ...enrichedReference,
      documentNumber: "21/1",
      metadata: { herausgeber: "BT", dokumentart: "Drucksache" },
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
    makeStepClient(stepWithGermanLabel, {
      ...proceedingRow,
      title: "Pflegeunterstützungsgesetz",
    }),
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

test("document view projection returns a discriminated union covering available, pagination, and all unavailable states in EN and DE", async () => {
  const enContext = parseSourceReturnContext({
    l: "en",
    q: "Care reform?",
    p: "1",
  }).context;
  const deContext = parseSourceReturnContext({
    l: "de",
    q: "Pflege?",
    p: "1",
  }).context;

  // 1. Available multi-page document
  const availableView = await getSourceDocumentPage(
    makeDocumentClient(),
    "3",
    2,
    "2",
  );
  assert.equal(availableView.status, "available");
  if (availableView.status !== "available") return;
  const enAvailable = projectSourceDocumentView(
    availableView,
    2,
    "en",
    enContext,
    "2",
  );
  assert.equal(enAvailable.status, "available");
  if (enAvailable.status !== "available") return;
  assert.equal(enAvailable.referenceId, "3");
  assert.equal(enAvailable.documentNumber, "20/6869");
  assert.equal(enAvailable.documentType.text, "Bill");
  assert.equal(enAvailable.stepLabel?.text, "Government bill");
  assert.equal(
    enAvailable.proceedingTitle,
    "Pflegeunterstützungs- und -entlastungsgesetz (PUEG)",
  );
  assert.equal(enAvailable.electoralTermText, "20th electoral term");
  assert.equal(enAvailable.publisherOfficial, "Deutscher Bundestag");
  assert.equal(enAvailable.pdfHref, `${pdfUrl}#page=2`);
  assert.equal(enAvailable.pdfHost, "dserver.bundestag.de");
  assert.equal(
    enAvailable.previousPageHref,
    "/source/document/3?page=1&step=2&l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(
    enAvailable.nextPageHref,
    "/source/document/3?page=3&step=2&l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(
    enAvailable.stepHref,
    "/source/step/2?l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(
    enAvailable.proceedingHref,
    "/source/proceeding/1?l=en&q=Care+reform%3F&p=1",
  );
  assert.equal(enAvailable.section?.label, "§ 1");
  assert.deepEqual(enAvailable.textBlocks, ["Housing grants."]);

  // Single-page document omits pagination
  const singlePageView = await getSourceDocumentPage(
    makeDocumentClient({ contentRow: { ...content, pageCount: 1 } }),
    "3",
    1,
    "2",
  );
  assert.equal(singlePageView.status, "available");
  if (singlePageView.status !== "available") return;
  const deSingle = projectSourceDocumentView(
    singlePageView,
    1,
    "de",
    deContext,
    "2",
  );
  assert.equal(deSingle.status, "available");
  if (deSingle.status !== "available") return;
  assert.equal(deSingle.documentType.text, "Gesetzentwurf");
  assert.equal(deSingle.electoralTermText, "20. Wahlperiode");
  assert.equal(deSingle.previousPageHref, null);
  assert.equal(deSingle.nextPageHref, null);

  // 2. Not processed (missing PDF content)
  const missingView = await getSourceDocumentPage(
    makeDocumentClient({ contentRow: null }),
    "3",
    2,
    "2",
  );
  assert.equal(missingView.status, "not-processed");
  if (missingView.status !== "not-processed") return;
  const projectedMissing = projectSourceDocumentView(
    missingView,
    2,
    "en",
    enContext,
    "2",
  );
  assert.equal(projectedMissing.status, "not-processed");
  if (projectedMissing.status !== "not-processed") return;
  assert.equal(projectedMissing.reasonKind, "missing");
  assert.equal(projectedMissing.pdfHref, `${pdfUrl}#page=2`);

  // 3. Not processed (stale revision)
  const staleView = await getSourceDocumentPage(
    makeDocumentClient({
      contentRow: { ...content, requestedUrl: "https://example.org/old.pdf" },
    }),
    "3",
    2,
    "2",
  );
  assert.equal(staleView.status, "not-processed");
  if (staleView.status !== "not-processed") return;
  const projectedStale = projectSourceDocumentView(
    staleView,
    2,
    "de",
    deContext,
    "2",
  );
  assert.equal(projectedStale.status, "not-processed");
  if (projectedStale.status !== "not-processed") return;
  assert.equal(projectedStale.reasonKind, "stale");

  // 4. Metadata-only (unsafe PDF URL / unconfirmed issuer)
  const metaOnlyView = await getSourceDocumentPage(
    makeDocumentClient({
      referenceRow: {
        ...enrichedReference,
        pdfUrl: "http://insecure.example.org/doc.pdf",
        metadata: {
          herausgeber: "OTHER",
          dokumentart: "Drucksache",
          drucksachetyp: "Gesetzentwurf",
        },
      },
    }),
    "3",
    1,
    "2",
  );
  assert.equal(metaOnlyView.status, "metadata-only");
  if (metaOnlyView.status !== "metadata-only") return;
  const projectedMetaOnly = projectSourceDocumentView(
    metaOnlyView,
    1,
    "de",
    deContext,
    "2",
  );
  assert.equal(projectedMetaOnly.status, "metadata-only");
  if (projectedMetaOnly.status !== "metadata-only") return;
  assert.equal(projectedMetaOnly.reasonKind, "unconfirmed-issuer");
  assert.equal(projectedMetaOnly.pdfHref, null);
  assert.equal(projectedMetaOnly.pdfHost, null);

  // 5. Page missing
  const pageMissingView = await getSourceDocumentPage(
    makeDocumentClient({ pageRow: null }),
    "3",
    99,
    "2",
  );
  assert.equal(pageMissingView.status, "page-missing");
  if (pageMissingView.status !== "page-missing") return;
  const projectedPageMissing = projectSourceDocumentView(
    pageMissingView,
    99,
    "en",
    enContext,
    "2",
  );
  assert.equal(projectedPageMissing.status, "page-missing");
  if (projectedPageMissing.status !== "page-missing") return;
  assert.equal(projectedPageMissing.pageCount, 5);
  assert.equal(projectedPageMissing.page, 99);
});
