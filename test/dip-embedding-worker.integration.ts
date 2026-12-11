import assert from "node:assert/strict";
import { test } from "node:test";
import { retryJob } from "../src/operations/retry.js";
import {
  EmbeddingRequestError,
  embeddingConfig,
} from "../src/dip/search/embedding.js";
import {
  drainDipEmbeddings,
  processNextDipEmbedding,
} from "../src/dip/jobs/embedding.js";
import { EMBED_PROCEEDING, EMBED_STEP } from "../src/dip/constants.js";
import { collectVorgang } from "../src/dip/collection/proceedings.js";
import { collectSteps } from "../src/dip/collection/steps.js";
import { dipSource, enqueueJob } from "../src/jobs/index.js";
import { isolatedDatabase } from "./dip-test-db.js";

function proceeding(title: string, withSummary = true) {
  return {
    id: "123",
    typ: "Vorgang",
    vorgangstyp: "Gesetzentwurf",
    wahlperiode: 21,
    titel: title,
    ...(withSummary ? { abstract: "Regelung für bezahlbaren Wohnraum." } : {}),
    aktualisiert: "2026-10-14T12:00:00+02:00",
  };
}

async function collect(
  prisma: Awaited<ReturnType<typeof isolatedDatabase>>,
  runId: string,
  title: string,
  withSummary = true,
) {
  await collectVorgang(prisma, {
    runId,
    electoralTerm: 21,
    fetchPage: async () => ({
      documents: [proceeding(title, withSummary)],
      cursor: "x",
      numFound: 1,
    }),
  });
}

test("proceeding jobs embed exact versions once and leave step jobs alone", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "embed-v1", "Wohnraumgesetz");
    await collect(prisma, "embed-v2", "Geändertes Wohnraumgesetz", false);
    const inputs: string[] = [];
    const embed = async (text: string) => {
      inputs.push(text);
      return Array.from({ length: 1024 }, () => 0.1);
    };
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          embed,
          operation: EMBED_PROCEEDING,
        })
      ).status,
      "succeeded",
    );
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          embed,
          operation: EMBED_PROCEEDING,
        })
      ).status,
      "succeeded",
    );
    assert.deepEqual(inputs, [
      "Wohnraumgesetz\n\nRegelung für bezahlbaren Wohnraum.",
      "Geändertes Wohnraumgesetz",
    ]);
    assert.deepEqual(
      await prisma.dipEmbedding.findMany({
        select: {
          sourceVersionNo: true,
          sourceEntity: true,
          sourceApiId: true,
          model: true,
          documentInstruction: true,
        },
        orderBy: { sourceVersionNo: "asc" },
      }),
      [1, 2].map((sourceVersionNo) => ({
        sourceVersionNo,
        sourceEntity: "vorgang",
        sourceApiId: "123",
        model: embeddingConfig().indexId,
        documentInstruction: embeddingConfig().documentInstruction,
      })),
    );

    // A crash after storing the vector but before marking success may replay it.
    const first = await prisma.processingJob.findFirstOrThrow({
      where: { runId: "embed-v1" },
    });
    await prisma.processingJob.update({
      where: { id: first.id },
      data: { status: "retrying", nextAttemptAt: new Date(0) },
    });
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          embed,
          operation: EMBED_PROCEEDING,
        })
      ).status,
      "succeeded",
    );
    assert.equal(await prisma.dipEmbedding.count(), 2);

    await prisma.$transaction((tx) =>
      enqueueJob(tx, {
        source: dipSource("/vorgangsposition", "21"),
        runId: "embed-v1",
        operation: EMBED_STEP,
        payload: { apiId: "456", versionNo: 1 },
      }),
    );
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          embed,
          operation: EMBED_PROCEEDING,
        })
      ).status,
      "empty",
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_STEP, status: "pending" },
      }),
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("model failure retries without changing the DIP source or checkpoint", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "embed-offline", "Wohnraumgesetz");
    const before = await prisma.dipCheckpoint.findUniqueOrThrow({
      where: {
        endpoint_electoralTerm: { endpoint: "/vorgang", electoralTerm: 21 },
      },
    });
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          operation: EMBED_PROCEEDING,
          embed: async () => {
            throw new Error("model offline");
          },
        })
      ).status,
      "retrying",
    );
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { runId: "embed-offline" },
    });
    assert.equal(job.lastError, "model offline");
    assert.ok(await prisma.proceeding.findUnique({ where: { apiId: "123" } }));
    assert.deepEqual(
      await prisma.dipCheckpoint.findUniqueOrThrow({
        where: {
          endpoint_electoralTerm: { endpoint: "/vorgang", electoralTerm: 21 },
        },
      }),
      before,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("a drain pass stops at the first retry and leaves the rest queued", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "drain-v1", "Wohnraumgesetz");
    await collect(prisma, "drain-v2", "Geändertes Wohnraumgesetz");
    await collect(prisma, "drain-v3", "Nochmals geändertes Wohnraumgesetz");
    let calls = 0;
    const outcomes = await drainDipEmbeddings(prisma, "drain-worker", {
      limit: 10,
      embed: async () => {
        calls++;
        if (calls === 2) throw new Error("model offline");
        return Array.from({ length: 1024 }, () => 0.1);
      },
    });
    // One failed attempt buys one retry, not the whole pass: the third job is
    // left pending for the next run instead of being claimed against a dead
    // provider.
    assert.deepEqual(
      outcomes.map((outcome) => outcome.status),
      ["succeeded", "retrying"],
    );
    assert.equal(calls, 2);
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_PROCEEDING, status: "pending" },
      }),
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("batch drain embeds multiple jobs in one provider call and releases siblings on failure", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "batch-v1", "Wohnraumgesetz");
    await collect(prisma, "batch-v2", "Geändertes Wohnraumgesetz");
    await collect(prisma, "batch-v3", "Nochmals geändertes Wohnraumgesetz");

    // Provider outage on the batch fails only the first job and releases the
    // remaining siblings back to pending without spending their retry budgets.
    const failedOutcomes = await drainDipEmbeddings(prisma, "batch-worker", {
      limit: 10,
      batchSize: 10,
      concurrency: 1,
      embedBatch: async () => {
        throw new Error("provider outage");
      },
    });
    assert.deepEqual(
      failedOutcomes.map((o) => o.status),
      ["retrying"],
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_PROCEEDING, status: "retrying", attempts: 1 },
      }),
      1,
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_PROCEEDING, status: "pending", attempts: 0 },
      }),
      2,
    );
    assert.equal(await prisma.jobAttempt.count(), 1);

    // Make the retrying job immediately ready and drain all three in one batch.
    await prisma.processingJob.updateMany({
      data: { nextAttemptAt: new Date(0) },
    });
    const batchSizes: number[] = [];
    const okOutcomes = await drainDipEmbeddings(prisma, "batch-worker", {
      limit: 10,
      batchSize: 10,
      concurrency: 1,
      embedBatch: async (texts) => {
        batchSizes.push(texts.length);
        return texts.map(() => Array.from({ length: 1024 }, () => 0.1));
      },
    });
    assert.deepEqual(batchSizes, [3]);
    assert.equal(okOutcomes.length, 3);
    assert.ok(okOutcomes.every((o) => o.status === "succeeded"));
    assert.equal(await prisma.dipEmbedding.count(), 3);
  } finally {
    await prisma.$disconnect();
  }
});

test("batch drain bisects 4xx input errors so only the bad job fails", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "bisect-v1", "Gültiger Entwurf Eins");
    await collect(prisma, "bisect-v2", "POISON_INPUT");
    await collect(prisma, "bisect-v3", "Gültiger Entwurf Drei");

    const outcomes = await drainDipEmbeddings(prisma, "bisect-worker", {
      limit: 10,
      batchSize: 10,
      concurrency: 1,
      embedBatch: async (texts) => {
        if (texts.some((text) => text.includes("POISON_INPUT"))) {
          throw new EmbeddingRequestError(
            "Embedding provider failed: HTTP 400",
            400,
          );
        }
        return texts.map(() => Array.from({ length: 1024 }, () => 0.1));
      },
    });
    assert.equal(outcomes.filter((o) => o.status === "succeeded").length, 2);
    assert.equal(outcomes.filter((o) => o.status === "retrying").length, 1);
    assert.equal(await prisma.dipEmbedding.count(), 2);
    const retrying = await prisma.processingJob.findMany({
      where: { status: "retrying" },
    });
    assert.equal(retrying.length, 1);
    assert.equal((retrying[0]!.payload as { versionNo: number }).versionNo, 2);
  } finally {
    await prisma.$disconnect();
  }
});

test("batch drain aborts immediately on 401/403 auth errors without bisecting siblings", async () => {
  const prisma = await isolatedDatabase();
  try {
    await collect(prisma, "auth-v1", "Gültiger Entwurf Eins");
    await collect(prisma, "auth-v2", "Gültiger Entwurf Zwei");
    await collect(prisma, "auth-v3", "Gültiger Entwurf Drei");

    let providerCalls = 0;
    const authMessage =
      "Embedding provider failed: HTTP 401 (expired_secret_key: Your API key has expired.)";
    const outcomes = await drainDipEmbeddings(prisma, "auth-worker", {
      limit: 10,
      batchSize: 10,
      concurrency: 1,
      embedBatch: async () => {
        providerCalls++;
        throw new EmbeddingRequestError(authMessage, 401);
      },
    });
    assert.equal(providerCalls, 1);
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0]!.status, "retrying");
    if (outcomes[0]!.status === "retrying") {
      assert.equal(outcomes[0]!.error, authMessage);
    }
    assert.equal(
      await prisma.processingJob.count({
        where: { operation: EMBED_PROCEEDING, status: "pending", attempts: 0 },
      }),
      2,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("step jobs embed saved labels and available descriptions for each version", async () => {
  const prisma = await isolatedDatabase();
  const step = (label: string, abstract?: string) => ({
    id: "456",
    typ: "Vorgangsposition",
    vorgangsposition: label,
    zuordnung: "BT",
    gang: false,
    fortsetzung: false,
    nachtrag: false,
    vorgangstyp: "Gesetzentwurf",
    titel: "Wohnraumgesetz",
    dokumentart: "Drucksache",
    vorgang_id: "123",
    datum: "2026-10-14",
    aktualisiert: "2026-10-14T12:00:00+02:00",
    fundstelle: { id: "789", dokumentnummer: "21/1", datum: "2026-10-14" },
    aktivitaet_anzahl: 0,
    ...(abstract ? { abstract } : {}),
  });
  const collectStep = (runId: string, document: ReturnType<typeof step>) =>
    collectSteps(prisma, {
      runId,
      electoralTerm: 21,
      fetchPage: async () => ({
        documents: [document],
        cursor: "x",
        numFound: 1,
      }),
    });
  try {
    await collectStep(
      "step-v1",
      step("Einbringung", "Mehr bezahlbarer Wohnraum."),
    );
    await collectStep("step-v2", step("Beratung"));
    await collect(prisma, "later-proceeding", "Späterer Vorgang");
    const inputs: string[] = [];
    const embed = async (text: string) => {
      inputs.push(text);
      return Array.from({ length: 1024 }, () => 0.1);
    };
    assert.equal(
      (await processNextDipEmbedding(prisma, "worker", { embed })).status,
      "succeeded",
    );
    assert.equal(
      (
        await processNextDipEmbedding(prisma, "worker", {
          embed,
          operation: EMBED_STEP,
        })
      ).status,
      "succeeded",
    );
    assert.deepEqual(inputs, [
      "Wohnraumgesetz\n\nEinbringung\n\nMehr bezahlbarer Wohnraum.",
      "Wohnraumgesetz\n\nBeratung",
    ]);
    assert.deepEqual(
      await prisma.dipEmbedding.findMany({
        select: {
          sourceEntity: true,
          sourceApiId: true,
          sourceVersionNo: true,
          model: true,
          documentInstruction: true,
        },
        orderBy: { sourceVersionNo: "asc" },
      }),
      [1, 2].map((sourceVersionNo) => ({
        sourceEntity: "vorgangsposition",
        sourceApiId: "456",
        sourceVersionNo,
        model: embeddingConfig().indexId,
        documentInstruction: embeddingConfig().documentInstruction,
      })),
    );
    assert.equal(
      await prisma.processingJob.count({
        where: { runId: "later-proceeding", status: "pending" },
      }),
      1,
    );
  } finally {
    await prisma.$disconnect();
  }
});

test("admin retry of a DIP job preserves the completed collection run", async () => {
  const prisma = await isolatedDatabase();
  const previousPort = process.env.OLLAMA_PORT;
  const previousFormat = process.env.EMBEDDING_API_FORMAT;
  const previousBaseUrl = process.env.EMBEDDING_BASE_URL;
  try {
    await collect(prisma, "embed-admin-retry", "Wohnraumgesetz");
    const runBefore = await prisma.run.findUniqueOrThrow({
      where: { id: "embed-admin-retry" },
    });
    const job = await prisma.processingJob.findFirstOrThrow({
      where: { runId: "embed-admin-retry" },
    });
    await prisma.processingJob.update({
      where: { id: job.id },
      data: { status: "exhausted", attempts: 5, lastError: "model offline" },
    });
    process.env.EMBEDDING_API_FORMAT = "ollama";
    delete process.env.EMBEDDING_BASE_URL;
    process.env.OLLAMA_PORT = "0";
    await retryJob(job.id);
    const retried = await prisma.processingJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    assert.equal(retried.status, "retrying");
    assert.match(
      retried.lastError ?? "",
      /OLLAMA_PORT must be a valid TCP port/,
    );
    assert.deepEqual(
      await prisma.run.findUniqueOrThrow({
        where: { id: "embed-admin-retry" },
      }),
      runBefore,
    );
  } finally {
    if (previousPort === undefined) delete process.env.OLLAMA_PORT;
    else process.env.OLLAMA_PORT = previousPort;
    if (previousFormat === undefined) delete process.env.EMBEDDING_API_FORMAT;
    else process.env.EMBEDDING_API_FORMAT = previousFormat;
    if (previousBaseUrl === undefined) delete process.env.EMBEDDING_BASE_URL;
    else process.env.EMBEDDING_BASE_URL = previousBaseUrl;
    await prisma.$disconnect();
  }
});
