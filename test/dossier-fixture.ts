import type { Dossier } from "../src/dip/explain/index.js";

export function makeDossier(
  apiId: string,
  overrides: Partial<Dossier> = {},
): Dossier {
  return {
    apiId,
    parentMissing: false,
    title: `Gesetz zur Reform ${apiId}`,
    proceedingVersionNo: 1,
    type: "Gesetzgebung",
    deliberationState: "Überwiesen",
    firstActivity: "2026-09-01T00:00:00.000Z",
    lastActivity: "2026-11-05T00:00:00.000Z",
    sourceUrl: `https://search.dip.bundestag.de/api/v1/vorgang/${apiId}`,
    steps: [
      {
        apiId: `step-${apiId}-1`,
        institution: "BT",
        label: "Gesetzentwurf",
        title: `Gesetz zur Reform ${apiId}`,
        text: "Entwurf zur Änderung der Netzentgelte ab 2029.",
        documentType: "Drucksache",
        documentDate: "2026-11-05T00:00:00.000Z",
        sourceUpdatedAt: "2026-11-05T00:00:00.000Z",
        firstObservedAt: "2026-11-05T00:00:00.000Z",
        lastObservedAt: "2026-11-05T00:00:00.000Z",
        versionNo: 2,
        versionId: `sv-${apiId}`,
        versionObservedAt: "2026-11-05T00:00:00.000Z",
        sourceUrl: `https://search.dip.bundestag.de/api/v1/vorgangsposition/step-${apiId}-1`,
        document: {
          referenceId: `doc-${apiId}`,
          number: `21/${apiId}`,
          drucksachetyp: "Gesetzentwurf",
          date: "2026-11-05T00:00:00.000Z",
          pdfUrl: `https://dserver.bundestag.de/btd/21/000/${apiId}.pdf`,
          metadata: {},
          observedAt: "2026-11-05T00:00:00.000Z",
        },
      },
    ],
    evidence: [
      {
        entity: "dokument",
        apiId: `doc-${apiId}`,
        versionNo: 1,
        score: 0.85,
        title: `21/${apiId}`,
        summary: null,
        stepLabel: null,
        proceedingApiId: apiId,
        page: 4,
        chunk: 0,
        passage: "Die Netzentgelte sollen ab 2029 neu geordnet werden.",
        excerpt: {
          status: "excerpt-eligible",
          text: "Die Netzentgelte sollen ab 2029 neu geordnet werden.",
        },
        document: {
          referenceId: `doc-${apiId}`,
          number: `21/${apiId}`,
          pdfUrl: `https://dserver.bundestag.de/btd/21/000/${apiId}.pdf`,
        },
        source: {
          endpoint: "/vorgangsposition",
          apiId: `step-${apiId}-1`,
          url: `https://dserver.bundestag.de/btd/21/000/${apiId}.pdf`,
        },
      },
    ],
    hasDocumentReference: true,
    hasPageEvidence: true,
    ranking: {
      strongestEvidence: 0.85,
      stepCount: 0.005,
      recency: 0.02,
      currentActivity: 0.02,
    },
    score: 0.895,
    ...overrides,
  } as unknown as Dossier;
}
