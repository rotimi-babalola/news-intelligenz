import assert from "node:assert/strict";
import { test } from "node:test";
import { collectSteps } from "../src/dip/collection/steps.js";
import { EMBED_DOCUMENT } from "../src/dip/constants.js";
import { storeDocumentVariant } from "../src/dip/db/index.js";
import { drainDocuments } from "../src/dip/documents/process.js";
import { isolatedDatabase } from "./dip-test-db.js";

const NOW = new Date("2026-10-20T12:00:00+02:00");
const HOT = "2026-10-09";
const pages = [
  { page: 1, text: "Drucksache 21/10010 Seite 1: Wohnraumgesetz." },
  { page: 2, text: "Drucksache 21/10010 Seite 2: Begründung." },
];

function step(id: string, referenceId: string, pdfUrl: string) {
  return {
    id,
    typ: "Vorgangsposition",
    vorgangsposition: "Kleine Anfrage",
    zuordnung: "BT",
    gang: false,
    fortsetzung: false,
    nachtrag: false,
    vorgangstyp: "Kleine Anfrage",
    titel: "Titel 340135",
    dokumentart: "Drucksache",
    vorgang_id: "340135",
    datum: HOT,
    aktualisiert: `${HOT}T13:24:22+02:00`,
    fundstelle: {
      id: referenceId,
      dokumentnummer: `21/${referenceId.slice(-4)}`,
      datum: HOT,
      pdf_url: pdfUrl,
    },
    aktivitaet_anzahl: 0,
  };
}

test("drainDocuments processes multiple PDF jobs concurrently and stores all variants", async () => {
  const prisma = await isolatedDatabase();
  try {
    for (let i = 0; i < 4; i++) {
      const url = `https://dserver.bundestag.de/btd/21/010/212000${i}.pdf`;
      await collectSteps(prisma, {
        runId: `doc-concurrent-${i}`,
        electoralTerm: 21,
        now: NOW,
        fetchPage: async () => ({
          documents: [step(String(702000 + i), String(29800000 + i), url)],
          cursor: "",
          numFound: 1,
        }),
      });
    }
    let active = 0;
    let maxActive = 0;
    const outcomes = await drainDocuments(prisma, "concurrent-doc-worker", {
      limit: 10,
      concurrency: 4,
      fetchPdf: async (url) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 25));
        active--;
        return {
          ok: true,
          bytes: Buffer.from(`%PDF-${url}`),
          finalUrl: url,
        };
      },
      extract: async () => pages,
      putPdf: async () => {},
    });
    assert.equal(outcomes.length, 4);
    assert.ok(outcomes.every((o) => o.status === "succeeded"));
    assert.ok(
      maxActive > 1,
      `expected concurrent fetches, saw maxActive=${maxActive}`,
    );
    assert.equal(await prisma.documentContent.count(), 4);
    assert.equal(await prisma.documentChunk.count(), 8);
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_DOCUMENT, status: "pending" },
      }),
      8,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("storeDocumentVariant serializes concurrent writes for the same reference under READ COMMITTED", async () => {
  const prisma = await isolatedDatabase();
  try {
    const base = {
      referenceId: "29990001",
      objectKey: "dip/29990001/v1.pdf",
      byteSize: 1024,
      finalUrl: "https://dserver.bundestag.de/btd/21/010/2129991.pdf",
      requestedUrl: "https://dserver.bundestag.de/btd/21/010/2129991.pdf",
      pages,
    };

    // Concurrent identical-hash writes must observe each other after the
    // advisory lock and converge on one variant without P2002.
    const sameHash = await Promise.all([
      storeDocumentVariant(prisma, { ...base, byteHash: "hash-same" }),
      storeDocumentVariant(prisma, { ...base, byteHash: "hash-same" }),
      storeDocumentVariant(prisma, { ...base, byteHash: "hash-same" }),
    ]);
    assert.equal(sameHash.filter((item) => !item.reused).length, 1);
    assert.equal(sameHash.filter((item) => item.reused).length, 2);
    assert.equal(await prisma.documentContent.count(), 1);

    // Concurrent distinct-hash writes must produce monotonic variants with
    // exactly one marked isLatest.
    const distinct = await Promise.all([
      storeDocumentVariant(prisma, {
        ...base,
        byteHash: "hash-next-a",
        objectKey: "dip/29990001/v2.pdf",
      }),
      storeDocumentVariant(prisma, {
        ...base,
        byteHash: "hash-next-b",
        objectKey: "dip/29990001/v3.pdf",
      }),
    ]);
    assert.deepEqual(
      distinct.map((item) => item.content.variantNo).sort((a, b) => a - b),
      [2, 3],
    );
    assert.equal(
      await prisma.documentContent.count({
        where: { referenceId: base.referenceId, isLatest: true },
      }),
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});
