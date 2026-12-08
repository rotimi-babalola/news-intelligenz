import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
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
  }
});
