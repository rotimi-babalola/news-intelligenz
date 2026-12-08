import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_PDF_BYTES } from "../src/dip/constants.js";
import {
  createPymupdfWorker,
  fetchDocumentPdf,
  inspectDocumentPdf,
  isPermanentFetchFailure,
  pymupdfExtractor,
} from "../src/dip/documents/pdf.js";
import { ByteBudgetGate } from "../src/dip/documents/process.js";
import { createCachedResolver } from "../src/url-safety.js";

const publicResolve = async () => ["203.0.113.10"];

function response(
  status: number,
  options: {
    headers?: Record<string, string>;
    body?: Uint8Array;
    onRead?: () => void;
  } = {},
) {
  const headers = new Map(
    Object.entries(options.headers ?? {}).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  return {
    status,
    headers: { get: (name: string) => headers.get(name.toLowerCase()) ?? null },
    arrayBuffer: async () => {
      options.onRead?.();
      return (options.body ?? new Uint8Array()).buffer as ArrayBuffer;
    },
  };
}

test("document fetch refuses a private destination before any request", async () => {
  let called = 0;
  const result = await fetchDocumentPdf(
    "http://127.0.0.1/secret.pdf",
    async () => {
      called += 1;
      return response(200);
    },
    publicResolve,
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "Blocked private/local destination",
  });
  assert.equal(called, 0);
});

test("document fetch follows one redirect and returns the bytes", async () => {
  const urls: string[] = [];
  const result = await fetchDocumentPdf(
    "https://dserver.bundestag.de/old.pdf",
    async (url) => {
      urls.push(url);
      return urls.length === 1
        ? response(302, { headers: { location: "/new.pdf" } })
        : response(200, {
            headers: { "content-type": "application/pdf" },
            body: new Uint8Array([1, 2, 3]),
          });
    },
    publicResolve,
  );
  assert.deepEqual(result, {
    ok: true,
    bytes: Buffer.from([1, 2, 3]),
    finalUrl: "https://dserver.bundestag.de/new.pdf",
  });
  assert.deepEqual(urls, [
    "https://dserver.bundestag.de/old.pdf",
    "https://dserver.bundestag.de/new.pdf",
  ]);
});

test("document fetch rejects non-PDF formats and oversized bodies", async () => {
  assert.deepEqual(
    await fetchDocumentPdf(
      "https://dserver.bundestag.de/x",
      async () => response(200, { headers: { "content-type": "text/html" } }),
      publicResolve,
    ),
    { ok: false, reason: "Unsupported format: text/html" },
  );
  const cap = 1024;
  assert.deepEqual(
    await fetchDocumentPdf(
      "https://dserver.bundestag.de/x",
      async () =>
        response(200, {
          headers: { "content-type": "application/pdf" },
          body: new Uint8Array(cap + 1),
        }),
      publicResolve,
      cap,
    ),
    { ok: false, reason: "Document exceeds size bound" },
  );
  assert.deepEqual(
    await fetchDocumentPdf(
      "https://dserver.bundestag.de/x",
      async () => response(404),
      publicResolve,
    ),
    { ok: false, reason: "HTTP 404" },
  );
});

test("only failures that cannot improve count as permanent", () => {
  assert.equal(isPermanentFetchFailure("HTTP 404"), true);
  assert.equal(isPermanentFetchFailure("HTTP 410"), true);
  assert.equal(isPermanentFetchFailure("Document exceeds size bound"), true);
  assert.equal(isPermanentFetchFailure("HTTP 500"), false);
  assert.equal(isPermanentFetchFailure("Fetch failed"), false);
});

test("document fetch rejects an oversized declared length before reading", async () => {
  let read = 0;
  const result = await fetchDocumentPdf(
    "https://dserver.bundestag.de/x",
    async () =>
      response(200, {
        headers: {
          "content-type": "application/pdf",
          "content-length": String(MAX_PDF_BYTES + 1),
        },
        onRead: () => {
          read += 1;
        },
      }),
    publicResolve,
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "Document exceeds size bound",
  });
  assert.equal(read, 0);
});

test("document fetch blocks hostnames resolving to private addresses", async () => {
  let called = 0;
  const result = await fetchDocumentPdf(
    "https://dserver.bundestag.de/x",
    async () => {
      called += 1;
      return response(200);
    },
    async () => ["10.1.2.3"],
  );
  assert.deepEqual(result, {
    ok: false,
    reason: "Blocked private/local destination",
  });
  assert.equal(called, 0);
});

test("extraction adapter parses page text and fails loudly otherwise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dip-pdf-"));
  const ok = join(dir, "ok.sh");
  writeFileSync(
    ok,
    '#!/bin/sh\ncat >/dev/null\nprintf \'{"pageCount":2,"pages":[{"page":1,"text":"Haushalt"},{"page":2,"text":"Anlage"}]}\'\n',
  );
  assert.deepEqual(
    await pymupdfExtractor(Buffer.from("%PDF"), {
      command: "sh",
      scriptPath: ok,
    }),
    [
      { page: 1, text: "Haushalt" },
      { page: 2, text: "Anlage" },
    ],
  );

  const broken = join(dir, "broken.sh");
  writeFileSync(
    broken,
    '#!/bin/sh\ncat >/dev/null\necho "cannot read PDF: boom" >&2\nexit 4\n',
  );
  await assert.rejects(
    pymupdfExtractor(Buffer.from("%PDF"), {
      command: "sh",
      scriptPath: broken,
    }),
    /PDF extraction failed: cannot read PDF: boom/,
  );

  const garbage = join(dir, "garbage.sh");
  writeFileSync(garbage, '#!/bin/sh\ncat >/dev/null\necho "not json"\n');
  await assert.rejects(
    pymupdfExtractor(Buffer.from("%PDF"), {
      command: "sh",
      scriptPath: garbage,
    }),
    /invalid JSON/,
  );
});

test("inspection adapter forwards request JSON, parses layout evidence, and reports stderr", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dip-inspect-"));
  const ok = join(dir, "ok.sh");
  writeFileSync(
    ok,
    '#!/bin/sh\ncat >/dev/null\nprintf \'{"pageCount":3,"pages":[{"page":2,"height":800,"lines":[{"text":"A.4 Heading","y":140}]}],"occurrences":[{"page":2,"text":"A.4 Heading","y":140}]}\'\n',
  );
  const request = {
    pages: [2, 3],
    headings: ["A.4 Heading"],
    startPage: 2,
    endPage: 2,
  };
  assert.deepEqual(
    await inspectDocumentPdf(Buffer.from("%PDF"), request, {
      command: "sh",
      scriptPath: ok,
    }),
    {
      pageCount: 3,
      pages: [
        { page: 2, height: 800, lines: [{ text: "A.4 Heading", y: 140 }] },
      ],
      occurrences: [{ page: 2, text: "A.4 Heading", y: 140 }],
    },
  );

  const broken = join(dir, "broken.sh");
  writeFileSync(
    broken,
    '#!/bin/sh\ncat >/dev/null\necho "inspect failed: corrupt" >&2\nexit 2\n',
  );
  await assert.rejects(
    inspectDocumentPdf(Buffer.from("%PDF"), request, {
      command: "sh",
      scriptPath: broken,
    }),
    /PDF inspection failed: inspect failed: corrupt/,
  );

  const invalid = join(dir, "invalid.sh");
  writeFileSync(invalid, "#!/bin/sh\ncat >/dev/null\nprintf '{}'\n");
  await assert.rejects(
    inspectDocumentPdf(Buffer.from("%PDF"), request, {
      command: "sh",
      scriptPath: invalid,
    }),
    /invalid layout evidence/,
  );
});

test("persistent PyMuPDF worker reuses one process across extractions and survives bad PDFs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dip-pdf-worker-"));
  const script = join(dir, "worker.mjs");
  writeFileSync(
    script,
    `let buf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0);
    if (buf.length < 4 + len) return;
    const body = buf.subarray(4, 4 + len).toString("utf8");
    buf = buf.subarray(4 + len);
    if (body === "BAD") {
      const err = Buffer.from("cannot read PDF: corrupt", "utf8");
      const hdr = Buffer.alloc(5);
      hdr.writeUInt8(1, 0);
      hdr.writeUInt32BE(err.length, 1);
      process.stdout.write(Buffer.concat([hdr, err]));
    } else {
      const payload = Buffer.from(JSON.stringify({
        pageCount: 1,
        pages: [{ page: 1, text: String(process.pid) + ":" + body }],
      }), "utf8");
      const hdr = Buffer.alloc(5);
      hdr.writeUInt8(0, 0);
      hdr.writeUInt32BE(payload.length, 1);
      process.stdout.write(Buffer.concat([hdr, payload]));
    }
  }
});
`,
  );
  const worker = createPymupdfWorker({
    command: process.execPath,
    scriptPath: script,
  });
  try {
    const [first, second] = await Promise.all([
      worker.extract(Buffer.from("doc-a")),
      worker.extract(Buffer.from("doc-b")),
    ]);
    const pidA = first[0]?.text.split(":")[0];
    const pidB = second[0]?.text.split(":")[0];
    assert.ok(pidA);
    assert.equal(pidA, pidB);
    assert.equal(first[0]?.text, `${pidA}:doc-a`);
    assert.equal(second[0]?.text, `${pidA}:doc-b`);

    await assert.rejects(
      worker.extract(Buffer.from("BAD")),
      /PDF extraction failed: cannot read PDF: corrupt/,
    );
    const third = await worker.extract(Buffer.from("doc-c"));
    assert.equal(third[0]?.text, `${pidA}:doc-c`);
  } finally {
    await worker.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("persistent PyMuPDF worker reassembles frames split across tiny stdout chunks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dip-pdf-chunked-"));
  const script = join(dir, "chunked-worker.mjs");
  writeFileSync(
    script,
    `let buf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32BE(0);
    if (buf.length < 4 + len) return;
    const body = buf.subarray(4, 4 + len).toString("utf8");
    buf = buf.subarray(4 + len);
    const payload = Buffer.from(JSON.stringify({
      pageCount: 1,
      pages: [{ page: 1, text: "chunked:" + body }],
    }), "utf8");
    const hdr = Buffer.alloc(5);
    hdr.writeUInt8(0, 0);
    hdr.writeUInt32BE(payload.length, 1);
    const frame = Buffer.concat([hdr, payload]);
    // Emit in 2-byte pieces so even the 5-byte header crosses chunk boundaries.
    for (let i = 0; i < frame.length; i += 2) {
      process.stdout.write(frame.subarray(i, i + 2));
    }
  }
});
`,
  );
  const worker = createPymupdfWorker({
    command: process.execPath,
    scriptPath: script,
  });
  try {
    const first = await worker.extract(Buffer.from("alpha"));
    const second = await worker.extract(Buffer.from("beta"));
    assert.equal(first[0]?.text, "chunked:alpha");
    assert.equal(second[0]?.text, "chunked:beta");
  } finally {
    await worker.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ByteBudgetGate debits synchronously on wake and runs oversized PDFs solo", async () => {
  const gate = new ByteBudgetGate(200);
  let activeBytes = 0;
  let peakBytes = 0;
  let activeCount = 0;
  let peakOversizedConcurrent = 0;
  const order: string[] = [];

  const runTask = async (label: string, size: number) => {
    const release = await gate.acquire(size);
    try {
      order.push(label);
      activeBytes += size;
      activeCount += 1;
      peakBytes = Math.max(peakBytes, activeBytes);
      if (size > 200)
        peakOversizedConcurrent = Math.max(
          peakOversizedConcurrent,
          activeCount,
        );
      await new Promise((resolve) => setTimeout(resolve, 15));
    } finally {
      activeBytes -= size;
      activeCount -= 1;
      release();
    }
  };

  // Three 180-byte tasks cannot overlap inside a 200-byte budget; a trailing
  // small task must not barge ahead of queued waiters.
  await Promise.all([
    runTask("a", 180),
    runTask("b", 180),
    runTask("c", 180),
    runTask("small", 10),
  ]);
  assert.equal(peakBytes, 190);
  assert.deepEqual(order, ["a", "b", "c", "small"]);

  // Oversized tasks (> budget) must each run strictly solo.
  peakBytes = 0;
  await Promise.all([runTask("mega1", 350), runTask("mega2", 350)]);
  assert.equal(peakOversizedConcurrent, 1);
  assert.equal(peakBytes, 350);
});

test("createCachedResolver coalesces concurrent lookups and bounds cache size", async () => {
  let calls = 0;
  const resolve = createCachedResolver({
    ttlMs: 60_000,
    maxEntries: 2,
    resolve: async (host) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 10));
      return [`203.0.113.${calls}:${host}`];
    },
  });

  const [a1, a2] = await Promise.all([
    resolve("a.example"),
    resolve("a.example"),
  ]);
  assert.deepEqual(a1, a2);
  assert.equal(calls, 1);

  await resolve("b.example");
  await resolve("c.example"); // evicts oldest ("a.example")
  await resolve("a.example");
  assert.equal(calls, 4);
});
