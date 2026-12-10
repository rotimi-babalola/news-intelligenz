import assert from "node:assert/strict";
import { test } from "node:test";
import { embeddingConfig } from "../src/dip/search/embedding.js";
import { saveDipEmbedding } from "../src/dip/db/index.js";
import { searchFollowUpDossiers } from "../src/dip/search/dossiers.js";
import { isolatedDatabase } from "./dip-test-db.js";

const unitVector = (x: number, y: number) => {
  const norm = Math.hypot(x, y);
  return [x / norm, y / norm, ...Array.from({ length: 1022 }, () => 0)];
};

test("searchFollowUpDossiers retrieves pinned evidence even when the query misses global top-N, embedding once", async () => {
  const prisma = await isolatedDatabase();
  const pdfUrl = "https://dserver.bundestag.de/pinned.pdf";
  try {
    // Two high-scoring unrelated proceedings fill globalLimit = 1.
    await prisma.proceeding.create({
      data: {
        apiId: "200",
        title: "Unrelated Budget Act",
        proceedingType: "Gesetzgebung",
        electoralTerm: 21,
        sourceUpdatedAt: new Date("2026-10-14"),
        metadata: {},
        latestVersionNo: 1,
      },
    });
    // Pinned proceeding has lower similarity to the anaphoric query, plus both
    // a step and a processed document chunk.
    await prisma.proceeding.create({
      data: {
        apiId: "100",
        title: "Pinned Grid Charge Act",
        proceedingType: "Gesetzgebung",
        electoralTerm: 21,
        sourceUpdatedAt: new Date("2026-10-14"),
        metadata: {},
        latestVersionNo: 1,
      },
    });
    await prisma.proceedingStep.create({
      data: {
        apiId: "1001",
        proceedingApiId: "100",
        institution: "BT",
        stepLabel: "Erste Beratung",
        title: "Grid charge debate",
        documentType: "Drucksache",
        sourceUpdatedAt: new Date("2026-10-14"),
        metadata: {},
        latestVersionNo: 1,
        documentReference: {
          create: {
            proceedingApiId: "100",
            referenceId: "9001",
            documentNumber: "21/9001",
            pdfUrl,
            metadata: { herausgeber: "BT", dokumentart: "Drucksache" },
            observedAt: new Date("2026-10-14"),
          },
        },
      },
    });
    const content = await prisma.documentContent.create({
      data: {
        referenceId: "9001",
        variantNo: 1,
        byteHash: "pinned-hash",
        byteSize: 10,
        pageCount: 1,
        objectKey: "documents/9001/pinned.pdf",
        requestedUrl: pdfUrl,
      },
    });
    await prisma.documentChunk.create({
      data: {
        contentId: content.id,
        pageNo: 1,
        chunkNo: 1,
        text: "The measure enters into force on 1 January 2029.",
      },
    });

    // A second pinned proceeding exists in the DB with no embeddings yet.
    await prisma.proceeding.create({
      data: {
        apiId: "101",
        title: "Unembedded Pinned Act",
        proceedingType: "Antrag",
        electoralTerm: 21,
        sourceUpdatedAt: new Date("2026-10-14"),
        metadata: {},
        latestVersionNo: 1,
      },
    });

    const config = embeddingConfig();
    const save = (
      sourceEntity: "vorgang" | "vorgangsposition" | "dokument",
      apiId: string,
      embedding: number[],
      extra?: { sourcePage?: number; sourceChunk?: number },
    ) =>
      saveDipEmbedding(prisma, {
        sourceEntity,
        apiId,
        versionNo: 1,
        model: config.indexId,
        documentInstruction: config.documentInstruction,
        queryInstruction: config.queryInstruction,
        embedding,
        ...extra,
      });

    // Query vector is (1, 0). Unrelated proceeding 200 aligns closely (0.99);
    // pinned proceeding 100 sits at a wider angle so globalLimit = 1 drops it.
    await save("vorgang", "200", unitVector(1, 0.05));
    await save("vorgang", "100", unitVector(0.3, 0.95));
    await save("vorgangsposition", "1001", unitVector(0.4, 0.91));
    await save("dokument", "9001", unitVector(0.5, 0.86), {
      sourcePage: 1,
      sourceChunk: 1,
    });

    let embedCalls = 0;
    const { pinned, global, enrichPages } = await searchFollowUpDossiers(
      prisma,
      "When does it take effect?",
      {
        pinnedApiIds: ["100", "101", "999"],
        globalLimit: 1,
      },
      {
        embed: async () => {
          embedCalls += 1;
          return unitVector(1, 0);
        },
      },
    );

    const enriched = await enrichPages(pinned);
    assert.equal(embedCalls, 1);
    assert.equal(enriched.length, pinned.length);
    // Global top-1 only contains the unrelated proceeding 200.
    assert.deepEqual(
      global.map((d) => d.apiId),
      ["200"],
    );
    // Scoped pinned retrieval still finds 100 (with its citable document page)
    // and 101 (with zero evidence), while omitting non-existent 999.
    assert.deepEqual(
      pinned.map((d) => d.apiId),
      ["100", "101"],
    );
    const pinned100 = pinned.find((d) => d.apiId === "100")!;
    assert.equal(pinned100.hasPageEvidence, true);
    assert.ok(pinned100.evidence.some((hit) => hit.entity === "dokument"));
    assert.ok(pinned100.ranking.strongestEvidence > 0.45);

    const pinned101 = pinned.find((d) => d.apiId === "101")!;
    assert.deepEqual(pinned101.evidence, []);
    assert.equal(pinned101.ranking.strongestEvidence, 0);
  } finally {
    await prisma.$disconnect();
  }
});
