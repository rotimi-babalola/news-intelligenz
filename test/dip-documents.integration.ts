import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { retryJob } from "../src/operations/retry.js";
import {
  backfillDocumentObjects,
  queueUnprocessedDocuments,
  type QueueUnprocessedDocumentsProgress,
} from "../src/dip/documents/backfill.js";
import {
  drainDocuments,
  processNextDocument,
  requestDocument,
} from "../src/dip/documents/process.js";
import { documentObjectKey } from "../src/dip/documents/object-store.js";
import { processNextDipEmbedding } from "../src/dip/jobs/embedding.js";
import {
  EMBED_DOCUMENT,
  EMBED_PROCEEDING,
  ON_DEMAND_PRIORITY,
} from "../src/dip/constants.js";
import { enqueueDocumentEmbeddings } from "../src/dip/jobs/queue.js";
import { collectSteps } from "../src/dip/collection/steps.js";
import { claimNextJob, requeueStaleClaims } from "../src/jobs/index.js";
import { isolatedDatabase } from "./dip-test-db.js";

const NOW = new Date("2026-10-20T12:00:00+02:00");
const PDF_URL = "https://dserver.bundestag.de/btd/21/010/2110010.pdf";
const HOT = "2026-10-09";

// Tests never reach R2; individual cases inject a recording putPdf.
type ProcessOptions = NonNullable<Parameters<typeof processNextDocument>[2]>;
function processDoc(
  prisma: Parameters<typeof processNextDocument>[0],
  workerId: string,
  options: ProcessOptions = {},
) {
  return processNextDocument(prisma, workerId, {
    putPdf: async () => {},
    ...options,
  });
}

function step(id: string, pdfUrl: string | null = PDF_URL) {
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
      id: "29701499",
      dokumentnummer: "21/1001",
      datum: HOT,
      ...(pdfUrl ? { pdf_url: pdfUrl } : {}),
    },
    aktivitaet_anzahl: 0,
  };
}

function collect(
  prisma: Awaited<ReturnType<typeof isolatedDatabase>>,
  runId: string,
  document = step("701400"),
  now = NOW,
) {
  return collectSteps(prisma, {
    runId,
    electoralTerm: 21,
    now,
    fetchPage: async () => ({
      documents: [document],
      cursor: "x",
      numFound: 1,
    }),
  });
}

const pages = [
  { page: 1, text: "Deutscher Bundestag Drucksache 21/1001" },
  { page: 2, text: "Anlage 1 Haushalt" },
];

test("a document job archives the PDF, stores pages and hands off embedding", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-collect-1");
    const checkpoint = await prisma.dipCheckpoint.findUniqueOrThrow({
      where: {
        endpoint_electoralTerm: {
          endpoint: "/vorgangsposition",
          electoralTerm: 21,
        },
      },
    });
    const bytes = Buffer.from("%PDF-1.7 page text");
    const uploaded = new Map<string, Buffer>();
    const result = await processDoc(prisma, "worker", {
      fetchPdf: async () => ({ ok: true, bytes, finalUrl: PDF_URL }),
      extract: async () => pages,
      putPdf: async (key, body) => {
        uploaded.set(key, body);
      },
    });
    assert.equal(result.status, "succeeded");
    if (result.status !== "succeeded") return;
    assert.equal(result.variantNo, 1);
    assert.equal(result.reused, false);

    const content = await prisma.documentContent.findFirstOrThrow({
      where: { referenceId: "29701499" },
    });
    assert.equal(content.requestedUrl, PDF_URL);
    assert.equal(content.byteSize, bytes.byteLength);
    assert.equal(content.pageCount, 2);
    assert.equal(content.isLatest, true);
    assert.equal(
      content.objectKey,
      documentObjectKey("29701499", content.byteHash),
    );
    assert.deepEqual(uploaded.get(content.objectKey), bytes);
    assert.deepEqual(
      await prisma.documentPage.findMany({
        where: { contentId: content.id },
        orderBy: { pageNo: "asc" },
        select: { pageNo: true, text: true },
      }),
      pages.map((page) => ({ pageNo: page.page, text: page.text })),
    );

    assert.deepEqual(
      await prisma.documentChunk.findMany({
        where: { contentId: content.id },
        orderBy: [{ pageNo: "asc" }, { chunkNo: "asc" }],
        select: { pageNo: true, chunkNo: true, text: true },
      }),
      pages.map((page) => ({ pageNo: page.page, chunkNo: 1, text: page.text })),
    );
    // One durable embedding job per passage, through the shared pipeline.
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_DOCUMENT, status: "pending" },
      }),
      pages.length,
    );
    const inputs: string[] = [];
    for (let call = 0; call < pages.length; call++)
      assert.equal(
        (
          await processNextDipEmbedding(prisma, "worker", {
            operation: EMBED_DOCUMENT,
            embed: async (text) => {
              inputs.push(text);
              return Array.from({ length: 1024 }, () => 0.1);
            },
          })
        ).status,
        "succeeded",
      );
    assert.deepEqual(
      inputs,
      pages.map((page) => page.text),
    );
    assert.deepEqual(
      await prisma.dipEmbedding.findMany({
        where: { sourceEntity: "dokument" },
        orderBy: { sourcePage: "asc" },
        select: {
          sourceApiId: true,
          sourceVersionNo: true,
          sourcePage: true,
          sourceChunk: true,
        },
      }),
      pages.map((page) => ({
        sourceApiId: "29701499",
        sourceVersionNo: 1,
        sourcePage: page.page,
        sourceChunk: 1,
      })),
    );

    // Document work never advances or holds the collection checkpoint.
    assert.deepEqual(
      await prisma.dipCheckpoint.findUniqueOrThrow({
        where: {
          endpoint_electoralTerm: {
            endpoint: "/vorgangsposition",
            electoralTerm: 21,
          },
        },
      }),
      checkpoint,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("long and empty PDF pages produce bounded passage jobs", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-chunks");
    const text = `${"Climate policy paragraph. ".repeat(80)}\n\n${"Budget paragraph. ".repeat(80)}`;
    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from("%PDF chunks"),
            finalUrl: PDF_URL,
          }),
          extract: async () => [
            { page: 1, text },
            { page: 2, text: "  " },
          ],
        })
      ).status,
      "succeeded",
    );
    const chunks = await prisma.documentChunk.findMany({
      orderBy: { chunkNo: "asc" },
    });
    assert.ok(chunks.length > 2);
    assert.ok(
      chunks.every((chunk) => chunk.pageNo === 1 && chunk.text.length <= 1200),
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_DOCUMENT },
      }),
      chunks.length,
    );
    const inputs: string[] = [];
    for (let i = 0; i < chunks.length; i++)
      assert.equal(
        (
          await processNextDipEmbedding(prisma, "worker", {
            operation: EMBED_DOCUMENT,
            embed: async (input) => {
              inputs.push(input);
              return Array(1024).fill(0.1);
            },
          })
        ).status,
        "succeeded",
      );
    assert.deepEqual(
      inputs,
      chunks.map((chunk) => chunk.text),
    );
    assert.equal(
      await prisma.dipEmbedding.count({ where: { sourceEntity: "dokument" } }),
      chunks.length,
    );
    const legacy = await prisma.processingJob.create({
      data: {
        dedupeKey: "legacy-page-job",
        sourceKind: "dip_endpoint",
        sourceKey: "/vorgangsposition",
        runId: "doc-chunks",
        operation: EMBED_DOCUMENT,
        payload: { referenceId: "29701499", variantNo: 1, pageNo: 1 },
      },
    });
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          operation: EMBED_DOCUMENT,
          jobId: legacy.id,
        })
      ).status,
      "succeeded",
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_DOCUMENT },
      }),
      chunks.length + 1,
    );
    assert.equal(
      await prisma.dipEmbedding.count({ where: { sourceEntity: "dokument" } }),
      chunks.length,
    );
    const batch = {
      runId: "doc-chunks",
      itemIndex: null,
      electoralTerm: null,
      referenceId: "29701499",
      variantNo: 1,
      model: "batch-test",
      chunks: Array.from({ length: 501 }, (_, index) => ({
        pageNo: 1,
        chunkNo: index + 1,
      })),
    };
    assert.equal(await enqueueDocumentEmbeddings(prisma, batch), 501);
    assert.equal(await enqueueDocumentEmbeddings(prisma, batch), 0);
    assert.equal(
      await prisma.processingJob.count({
        where: { payload: { path: ["model"], equals: "batch-test" } },
      }),
      501,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("identical bytes reuse the cache and changed bytes add a retained variant", async () => {
  const prisma = await isolatedDatabase();
  try {
    const firstBytes = Buffer.from("%PDF variant one");
    let bytes = firstBytes;
    const fetchPdf = async () => ({
      ok: true as const,
      bytes,
      finalUrl: PDF_URL,
    });
    const extract = async () => pages;

    await collect(prisma, "doc-cache-1");
    assert.equal(
      (await processDoc(prisma, "worker", { fetchPdf, extract })).status,
      "succeeded",
    );

    // A changed reference (new pdf_url) is new work, but identical bytes are
    // the same content variant: nothing is fetched twice into the cache.
    await collect(prisma, "doc-cache-2", step("701400", `${PDF_URL}?v=2`));
    const reused = await processDoc(prisma, "worker", {
      fetchPdf,
      extract,
    });
    assert.equal(reused.status, "succeeded");
    if (reused.status === "succeeded") assert.equal(reused.reused, true);
    assert.equal(await prisma.documentContent.count(), 1);
    const first = await prisma.documentContent.findFirstOrThrow();

    // Changed bytes are a distinct variant; the earlier variant is retained
    // but no longer the searchable one.
    bytes = Buffer.from("%PDF variant two");
    await collect(prisma, "doc-cache-3", step("701400", `${PDF_URL}?v=3`));
    const changed = await processDoc(prisma, "worker", {
      fetchPdf,
      extract,
    });
    assert.equal(changed.status, "succeeded");
    if (changed.status === "succeeded") assert.equal(changed.variantNo, 2);
    const contents = await prisma.documentContent.findMany({
      orderBy: { variantNo: "asc" },
    });
    assert.deepEqual(
      contents.map((row) => [row.variantNo, row.isLatest]),
      [
        [1, false],
        [2, true],
      ],
    );
    assert.equal(await prisma.documentPage.count(), 4);
    assert.ok(
      await prisma.documentPage.count({ where: { contentId: first.id } }),
    );

    // Reverting to earlier bytes reuses variant 1 and makes it latest again.
    bytes = firstBytes;
    await collect(prisma, "doc-cache-4", step("701400", `${PDF_URL}?v=4`));
    const reverted = await processDoc(prisma, "worker", {
      fetchPdf,
      extract,
    });
    assert.equal(reverted.status, "succeeded");
    if (reverted.status === "succeeded") {
      assert.equal(reverted.variantNo, 1);
      assert.equal(reverted.reused, true);
    }
    assert.deepEqual(
      (
        await prisma.documentContent.findMany({ orderBy: { variantNo: "asc" } })
      ).map((row) => [row.variantNo, row.isLatest]),
      [
        [1, true],
        [2, false],
      ],
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("missing and failed PDFs keep the reference and retry separately", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-missing", step("701400", null));
    const missing = await processDoc(prisma, "worker", {
      fetchPdf: async () => {
        throw new Error("fetch must not run without a url");
      },
    });
    assert.equal(missing.status, "retrying");
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { operation: "process_document" },
    });
    assert.equal(job.lastError, "Document reference has no pdf_url");
    assert.equal(await prisma.documentContent.count(), 0);
    const reference = await prisma.documentReference.findUniqueOrThrow({
      where: { stepApiId: "701400" },
    });
    assert.equal(reference.pdfUrl, null);
    assert.equal(reference.documentNumber, "21/1001");

    // A transient fetch failure backs off and later succeeds on the same job.
    await collect(prisma, "doc-failed", step("701401"));
    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf: async () => ({ ok: false, reason: "HTTP 503" }),
        })
      ).status,
      "retrying",
    );
    const failed = await prisma.processingJob.findFirstOrThrow({
      where: {
        operation: "process_document",
        payload: { path: ["stepApiId"], equals: "701401" },
      },
    });
    assert.equal(failed.lastError, "Document fetch failed: HTTP 503");
    await prisma.processingJob.update({
      where: { id: failed.id },
      data: { nextAttemptAt: new Date(0) },
    });
    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from("%PDF recovered"),
            finalUrl: PDF_URL,
          }),
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("an on-demand request returns metadata and jumps the queue", async () => {
  const prisma = await isolatedDatabase();
  try {
    // A cold reference: the background hot subset leaves it alone.
    await collect(
      prisma,
      "doc-demand-cold",
      step("701410"),
      new Date("2027-01-01T00:00:00Z"),
    );
    // An older background job that would otherwise be claimed next.
    const background = {
      ...step("701411"),
      fundstelle: {
        ...step("701411").fundstelle,
        id: "29701500",
        pdf_url: "https://dserver.bundestag.de/btd/21/010/2110020.pdf",
      },
    };
    await collect(prisma, "doc-demand-hot", background);
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: "process_document" },
      }),
      1,
    );

    const requested = await requestDocument(prisma, "29701499");
    assert.ok(requested);
    if (!requested) return;
    assert.equal(requested.reference.pdfUrl, PDF_URL);
    assert.equal(requested.reference.documentNumber, "21/1001");
    assert.deepEqual(requested.eligibility, {
      status: "metadata-only",
      reason: "Unconfirmed official issuer",
    });
    await prisma.documentReference.update({
      where: { stepApiId: "701410" },
      data: { metadata: { herausgeber: "BT", dokumentart: "Drucksache" } },
    });
    assert.equal(
      (await requestDocument(prisma, "29701499"))?.eligibility.status,
      "excerpt-eligible",
    );
    assert.equal(requested.processed, false);
    assert.equal(requested.job?.priority, ON_DEMAND_PRIORITY);
    assert.equal(requested.job?.status, "pending");

    // Repeating the request converges on the same job instead of adding one.
    await requestDocument(prisma, "29701499");
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: "process_document" },
      }),
      2,
    );

    // The raised job is processed first, ahead of older background work.
    const fetched: string[] = [];
    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf: async (url) => {
            fetched.push(url);
            return {
              ok: true,
              bytes: Buffer.from("%PDF on demand"),
              finalUrl: url,
            };
          },
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
    assert.deepEqual(fetched, [PDF_URL]);
    // The on-demand priority carries into the per-page embedding jobs.
    assert.deepEqual(
      await prisma.processingJob.findMany({
        where: { operation: EMBED_DOCUMENT },
        select: { priority: true },
      }),
      pages.map(() => ({ priority: ON_DEMAND_PRIORITY })),
    );

    const processed = await requestDocument(prisma, "29701499");
    assert.equal(processed?.processed, true);
    assert.equal(processed?.variant?.variantNo, 1);

    // A changed reference is unprocessed again even though an earlier variant
    // of the same document is cached.
    await collect(
      prisma,
      "doc-demand-changed",
      step("701410", `${PDF_URL}?v=2`),
      new Date("2027-01-01T00:00:00Z"),
    );
    const changed = await requestDocument(prisma, "29701499");
    assert.equal(changed?.processed, false);
    assert.equal(changed?.variant, null);
    assert.equal(changed?.job?.status, "pending");
    assert.equal(changed?.job?.priority, ON_DEMAND_PRIORITY);

    assert.equal(await requestDocument(prisma, "999"), null);
  } finally {
    await prisma.$disconnect();
  }
});

test("concurrent variants keep unique numbers and one latest row", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-race-1", step("701420", `${PDF_URL}?a`));
    await collect(prisma, "doc-race-2", step("701420", `${PDF_URL}?b`));
    const jobs = await prisma.processingJob.findMany({
      where: { operation: "process_document" },
      orderBy: { createdAt: "asc" },
    });
    assert.equal(jobs.length, 2);
    const results = await Promise.all(
      jobs.map((job, index) =>
        processDoc(prisma, `worker-${index}`, {
          jobId: job.id,
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from(`%PDF concurrent ${index}`),
            finalUrl: PDF_URL,
          }),
          extract: async () => pages,
        }),
      ),
    );
    assert.deepEqual(
      results.map((result) => result.status),
      ["succeeded", "succeeded"],
    );
    const contents = await prisma.documentContent.findMany({
      orderBy: { variantNo: "asc" },
    });
    assert.deepEqual(
      contents.map((row) => row.variantNo),
      [1, 2],
    );
    assert.equal(contents.filter((row) => row.isLatest).length, 1);
  } finally {
    await prisma.$disconnect();
  }
});

test("an on-demand request revives an exhausted document job", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-exhausted");
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { operation: "process_document" },
    });
    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        status: "exhausted",
        attempts: job.maxAttempts,
        lastError: "HTTP 503",
        nextAttemptAt: new Date(0),
      },
    });

    const requested = await requestDocument(prisma, "29701499");
    assert.equal(requested?.job?.status, "pending");
    assert.equal(requested?.job?.priority, ON_DEMAND_PRIORITY);
    const revived = await prisma.processingJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    assert.equal(revived.status, "pending");
    assert.equal(revived.maxAttempts, job.maxAttempts * 2);
    assert.equal(revived.lastError, null);
  } finally {
    await prisma.$disconnect();
  }
});

test("every worker pass reclaims expired leases, whichever entry point runs", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-recovery");
    const claimed = await claimNextJob(prisma, "dying-worker", 20, {
      operation: "process_document",
    });
    assert.ok(claimed);
    await new Promise((resolve) => setTimeout(resolve, 60));
    // The embedding entry point has nothing to embed, but the pass still
    // reclaims the document worker's expired lease before claiming.
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "embedding-worker", {
          operation: EMBED_PROCEEDING,
        })
      ).status,
      "empty",
    );
    const recovered = await prisma.processingJob.findUniqueOrThrow({
      where: { id: claimed.id },
    });
    assert.equal(recovered.status, "retrying");
    assert.equal(recovered.nextAttemptAt.getTime(), 0);
    // The document drain then processes the reclaimed job on its next pass.
    assert.equal(
      (
        await processDoc(prisma, "document-worker", {
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from("%PDF recovered"),
            finalUrl: PDF_URL,
          }),
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("a worker restart resumes the claimed document job", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-restart");
    const claimed = await claimNextJob(prisma, "dying-worker", undefined, {
      operation: "process_document",
    });
    assert.ok(claimed);
    await prisma.processingJob.update({
      where: { id: claimed.id },
      data: { leaseExpiresAt: new Date(Date.now() - 1000) },
    });
    assert.equal((await requeueStaleClaims(prisma)).count, 1);
    assert.equal(
      (
        await processDoc(prisma, "new-worker", {
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from("%PDF after restart"),
            finalUrl: PDF_URL,
          }),
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
    assert.equal(await prisma.documentContent.count(), 1);
  } finally {
    await prisma.$disconnect();
  }
});

test("admin retry reprocesses an exhausted document job", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(
      prisma,
      "doc-admin-retry",
      step("701402", "http://127.0.0.1:1/doc.pdf"),
    );
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { operation: "process_document" },
    });
    await prisma.processingJob.update({
      where: { id: job.id },
      data: {
        status: "exhausted",
        attempts: job.maxAttempts,
        lastError: "HTTP 503",
        nextAttemptAt: new Date(0),
      },
    });
    await retryJob(job.id);
    const retried = await prisma.processingJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    assert.equal(retried.attempts, job.maxAttempts + 1);
    assert.equal(retried.maxAttempts, job.maxAttempts * 2);
    assert.equal(
      retried.lastError,
      "Document fetch failed: Blocked private/local destination",
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("an upload failure retries without storing a row and archives on retry", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "doc-upload-fail");
    const bytes = Buffer.from("%PDF upload retry");
    let uploads = 0;
    const failed = await processDoc(prisma, "worker", {
      fetchPdf: async () => ({ ok: true, bytes, finalUrl: PDF_URL }),
      extract: async () => pages,
      putPdf: async () => {
        uploads += 1;
        throw new Error("R2 unavailable");
      },
    });
    assert.equal(failed.status, "retrying");
    assert.equal(uploads, 1);
    // The row (and its pages) only appears after a successful upload, so a
    // retry never leaves a cache entry pointing at a missing object.
    assert.equal(await prisma.documentContent.count(), 0);
    assert.equal(await prisma.documentPage.count(), 0);

    await prisma.processingJob.updateMany({
      data: { nextAttemptAt: new Date(0) },
    });
    const retried = await processDoc(prisma, "worker", {
      fetchPdf: async () => ({ ok: true, bytes, finalUrl: PDF_URL }),
      extract: async () => pages,
    });
    assert.equal(retried.status, "succeeded");
    const stored = await prisma.documentContent.findFirstOrThrow();
    assert.equal(
      stored.objectKey,
      documentObjectKey("29701499", stored.byteHash),
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("a legacy row with no object key is archived on the next fetch", async () => {
  const prisma = await isolatedDatabase();
  try {
    const bytes = Buffer.from("%PDF legacy row");
    const fetchPdf = async () => ({
      ok: true as const,
      bytes,
      finalUrl: PDF_URL,
    });
    await collect(prisma, "doc-legacy-1");
    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf,
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
    const stored = await prisma.documentContent.findFirstOrThrow();
    await prisma.documentContent.update({
      where: { id: stored.id },
      data: { objectKey: null },
    });

    // A new reference revision enqueues new work; identical bytes hit the
    // cache, which still needs its missing object archived.
    await collect(prisma, "doc-legacy-2", step("701400", `${PDF_URL}?legacy`));
    const uploaded: string[] = [];
    const repaired = await processDoc(prisma, "worker", {
      fetchPdf,
      extract: async () => {
        throw new Error("cache hit must not extract");
      },
      putPdf: async (key) => {
        uploaded.push(key);
      },
    });
    assert.equal(repaired.status, "succeeded");
    if (repaired.status === "succeeded") assert.equal(repaired.reused, true);
    const row = await prisma.documentContent.findUniqueOrThrow({
      where: { id: stored.id },
    });
    assert.equal(row.objectKey, documentObjectKey("29701499", stored.byteHash));
    assert.deepEqual(uploaded, [row.objectKey]);
    assert.equal(await prisma.documentContent.count(), 1);
  } finally {
    await prisma.$disconnect();
  }
});

test("backfill archives retained bytes and skips unrecoverable rows", async () => {
  const prisma = await isolatedDatabase();
  try {
    const bytes = Buffer.from("%PDF retained");
    const byteHash = createHash("sha256").update(bytes).digest("hex");
    const archived = await prisma.documentContent.create({
      data: {
        referenceId: "legacy-with-bytes",
        variantNo: 1,
        byteHash,
        byteSize: bytes.byteLength,
        pageCount: 0,
        objectKey: null,
        bytes,
      },
    });
    const skipped = await prisma.documentContent.create({
      data: {
        referenceId: "legacy-without-bytes",
        variantNo: 1,
        byteHash: "0".repeat(64),
        byteSize: 0,
        pageCount: 0,
        objectKey: null,
      },
    });
    const uploaded = new Map<string, Buffer>();
    const result = await backfillDocumentObjects(prisma, {
      putPdf: async (key, body) => {
        uploaded.set(key, body);
      },
      fetchPdf: async () => {
        throw new Error("no source url to fetch");
      },
    });
    assert.deepEqual(result, { archived: 1, skipped: 1, failed: 0 });
    const repaired = await prisma.documentContent.findUniqueOrThrow({
      where: { id: archived.id },
    });
    assert.equal(
      repaired.objectKey,
      documentObjectKey("legacy-with-bytes", byteHash),
    );
    assert.equal(repaired.bytes, null);
    assert.deepEqual(uploaded.get(repaired.objectKey), bytes);
    assert.equal(
      (
        await prisma.documentContent.findUniqueOrThrow({
          where: { id: skipped.id },
        })
      ).objectKey,
      null,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("backfill queues cold eligible documents until a current variant exists", async () => {
  const prisma = await isolatedDatabase();
  try {
    // Cold: collection leaves a reference outside the 14-day hot window alone.
    await collect(
      prisma,
      "doc-backfill-cold",
      step("701420"),
      new Date("2027-01-01T00:00:00Z"),
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: "process_document" },
      }),
      0,
    );
    await prisma.documentReference.update({
      where: { stepApiId: "701420" },
      data: { metadata: { herausgeber: "BT", dokumentart: "Drucksache" } },
    });

    const progress: QueueUnprocessedDocumentsProgress[] = [];
    assert.deepEqual(
      await queueUnprocessedDocuments(prisma, {
        dryRun: true,
        onProgress: (item) => progress.push(item),
      }),
      { queued: 1, current: 0, existing: 0, skipped: 0 },
    );
    assert.deepEqual(progress, [
      {
        queued: 1,
        current: 0,
        existing: 0,
        skipped: 0,
        scanned: 1,
        total: 1,
        cursor: "29701499",
      },
    ]);
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: "process_document" },
      }),
      0,
    );

    assert.deepEqual(await queueUnprocessedDocuments(prisma), {
      queued: 1,
      current: 0,
      existing: 0,
      skipped: 0,
    });
    // A queued job is left alone, so a rerun neither duplicates nor reports it.
    assert.deepEqual(await queueUnprocessedDocuments(prisma), {
      queued: 0,
      current: 0,
      existing: 1,
      skipped: 0,
    });
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { operation: "process_document" },
    });
    assert.equal(job.priority, 0);
    assert.equal(job.status, "pending");
    assert.equal(
      (job.payload as { referenceId: string }).referenceId,
      "29701499",
    );

    assert.equal(
      (
        await processDoc(prisma, "worker", {
          fetchPdf: async () => ({
            ok: true,
            bytes: Buffer.from("%PDF backfill"),
            finalUrl: PDF_URL,
          }),
          extract: async () => pages,
        })
      ).status,
      "succeeded",
    );
    assert.deepEqual(await queueUnprocessedDocuments(prisma), {
      queued: 0,
      current: 1,
      existing: 0,
      skipped: 0,
    });
  } finally {
    await prisma.$disconnect();
  }
});

test("drainDocuments processes multiple PDF jobs concurrently and stores all variants", async () => {
  const prisma = await isolatedDatabase();
  try {
    for (let i = 0; i < 4; i++) {
      await collect(prisma, `doc-concurrent-${i}`, {
        ...step(
          String(702000 + i),
          `https://dserver.bundestag.de/btd/21/010/212000${i}.pdf`,
        ),
        fundstelle: {
          id: String(29800000 + i),
          dokumentnummer: `21/200${i}`,
          datum: HOT,
          pdf_url: `https://dserver.bundestag.de/btd/21/010/212000${i}.pdf`,
        },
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
