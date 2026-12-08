import { execFile, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  FETCH_USER_AGENT,
  createCachedResolver,
  defaultFetch,
  fetchWithRedirects,
  type ResolveHost,
} from "../../url-safety";
import { MAX_PDF_BYTES, PDF_FETCH_TIMEOUT_MS } from "../constants";
import type { PdfEvidence } from "./section-evidence";

// Fetched PDF bytes and their extracted page text. Fetching and extraction are
// independent of DIP collection: this module never touches a checkpoint and
// treats every failure as a retryable document-job failure rather than a
// collection failure.

type FetchedPdf =
  { ok: true; bytes: Buffer; finalUrl: string } | { ok: false; reason: string };

// 404/410 means the source never published the file at that link, and a
// declared size over the bound never gets smaller. Retrying cannot change
// either, so the document job is exhausted on the first attempt.
export function isPermanentFetchFailure(reason: string) {
  return (
    reason === "HTTP 404" ||
    reason === "HTTP 410" ||
    reason === "Document exceeds size bound"
  );
}

type PdfFetchFn = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

// Short-TTL bounded DNS cache for PDF downloads: nearly every parliamentary PDF
// lives on dserver.bundestag.de, avoiding redundant resolver round trips while
// keeping every SSRF private-IP check intact.
const defaultResolveHost = createCachedResolver();

// Metadata and the original link are retained before this runs, so a failed
// fetch only fails the document job: the source reference stays intact.
export async function fetchDocumentPdf(
  rawUrl: string,
  fetchFn: PdfFetchFn = defaultFetch,
  resolveHost: ResolveHost = defaultResolveHost,
  maxBytes: number = MAX_PDF_BYTES,
): Promise<FetchedPdf> {
  const result = await fetchWithRedirects(rawUrl, {
    fetchFn,
    headers: {
      "user-agent": FETCH_USER_AGENT,
      accept: "application/pdf",
    },
    timeoutMs: PDF_FETCH_TIMEOUT_MS,
    contentType: /application\/pdf|application\/octet-stream/i,
    maxBytes,
    sizeReason: "Document exceeds size bound",
    resolveHost,
    checkContentLength: true,
    emptyReason: "Empty document",
    read: async (response) => {
      const bytes = Buffer.from(await response.arrayBuffer());
      return { bytes: bytes.byteLength, value: bytes };
    },
  });
  if (!result.ok) return result;
  return { ok: true, bytes: result.value, finalUrl: result.finalUrl };
}

export type ExtractedPage = { page: number; text: string };
export type PageExtractor = (bytes: Buffer) => Promise<ExtractedPage[]>;

type PdfScriptOptions = {
  /** Interpreter and script are injectable so tests need no Python. */
  command?: string;
  scriptPath?: string;
  maxBufferBytes?: number;
};

function parseExtractedPages(body: unknown): ExtractedPage[] {
  const parsed = body as { pages?: unknown };
  if (!Array.isArray(parsed?.pages))
    throw new Error("PDF extraction returned no pages");
  const pages: ExtractedPage[] = [];
  for (const [index, value] of parsed.pages.entries()) {
    const page = value as { page?: unknown; text?: unknown };
    const pageNo =
      typeof page?.page === "number" && Number.isInteger(page.page)
        ? page.page
        : index + 1;
    if (typeof page?.text !== "string")
      throw new Error("PDF extraction returned an invalid page");
    pages.push({ page: pageNo, text: page.text });
  }
  return pages;
}

// Shared PyMuPDF child-process adapter: pipes PDF bytes over stdin, captures
// stderr diagnostics, and parses JSON output.
function runPythonPdfScript(
  bytes: Buffer,
  {
    scriptName,
    args = [],
    label,
    defaultMaxBufferBytes,
    options = {},
  }: {
    scriptName: string;
    args?: string[];
    label: string;
    defaultMaxBufferBytes: number;
    options?: PdfScriptOptions;
  },
): Promise<unknown> {
  const command = options.command ?? "python3";
  const scriptPath =
    options.scriptPath ?? join(process.cwd(), "scripts", scriptName);
  return new Promise((resolve, reject) => {
    const child = execFile(
      /* turbopackIgnore: true */
      command,
      [scriptPath, ...args],
      { maxBuffer: options.maxBufferBytes ?? defaultMaxBufferBytes },
      (error, stdout, stderr) => {
        if (error)
          return reject(
            new Error(
              `${label} failed: ${(stderr || error.message).trim().slice(0, 2000)}`,
            ),
          );
        try {
          resolve(JSON.parse(stdout) as unknown);
        } catch {
          reject(new Error(`${label} returned invalid JSON`));
        }
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(bytes);
  });
}

// PyMuPDF runs in a child process: Node has no native PDF text extraction, and
// the script keeps the model-free extraction step small and inspectable.
export async function pymupdfExtractor(
  bytes: Buffer,
  options: PdfScriptOptions = {},
): Promise<ExtractedPage[]> {
  const body = await runPythonPdfScript(bytes, {
    scriptName: "extract_pdf.py",
    label: "PDF extraction",
    defaultMaxBufferBytes: 64 * 1024 * 1024,
    options,
  });
  return parseExtractedPages(body);
}

// Recycle the persistent Python worker after extracting a very large PDF so
// PyMuPDF's native allocator returns memory to the OS on 2 GB cron plans.
const WORKER_RECYCLE_PDF_BYTES = 50_000_000;

// Persistent PyMuPDF worker: spawns python3 + imports pymupdf once and serves
// length-prefixed extraction frames across an entire drain pass.
export function createPymupdfWorker(options: PdfScriptOptions = {}): {
  extract: PageExtractor;
  close: () => Promise<void>;
} {
  const command = options.command ?? "python3";
  const scriptPath =
    options.scriptPath ?? join(process.cwd(), "scripts", "extract_pdf.py");
  const maxBufferBytes = options.maxBufferBytes ?? 64 * 1024 * 1024;
  let child: ChildProcess | null = null;
  let stderrChunks: Buffer[] = [];
  let stdoutChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let pending: {
    resolve: (pages: ExtractedPage[]) => void;
    reject: (error: Error) => void;
  } | null = null;
  let serial: Promise<void> = Promise.resolve();

  const teardown = (reason?: Error) => {
    const proc = child;
    child = null;
    stdoutChunks = [];
    stdoutBytes = 0;
    const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
    stderrChunks = [];
    if (pending) {
      const { reject } = pending;
      pending = null;
      const detail = stderr || reason?.message || "worker exited unexpectedly";
      reject(new Error(`PDF extraction failed: ${detail.slice(0, 2000)}`));
    }
    if (proc && !proc.killed) {
      proc.stdin?.end();
      proc.kill();
    }
  };

  const ensureChild = (): ChildProcess => {
    if (child && !child.killed && child.exitCode === null) return child;
    stderrChunks = [];
    stdoutChunks = [];
    stdoutBytes = 0;
    const proc = spawn(
      /* turbopackIgnore: true */
      command,
      [scriptPath, "--worker"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    child = proc;
    proc.stderr?.on("data", (chunk: Buffer) => {
      if (child === proc && stderrChunks.length < 16) stderrChunks.push(chunk);
    });
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (child !== proc) return;
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
      if (!pending || stdoutBytes < 5) return;
      if (stdoutChunks[0]!.length < 5) {
        stdoutChunks = [Buffer.concat(stdoutChunks, stdoutBytes)];
      }
      const head = stdoutChunks[0]!;
      const status = head.readUInt8(0);
      const length = head.readUInt32BE(1);
      if (length > maxBufferBytes) {
        teardown(new Error("PDF extraction exceeded maxBuffer"));
        return;
      }
      const frameBytes = 5 + length;
      if (stdoutBytes < frameBytes) return;
      const frame =
        stdoutChunks.length === 1
          ? stdoutChunks[0]!
          : Buffer.concat(stdoutChunks, stdoutBytes);
      const payload = frame.subarray(5, frameBytes).toString("utf8");
      if (frame.length === frameBytes) {
        stdoutChunks = [];
        stdoutBytes = 0;
      } else {
        // Copy only the trailing bytes so the completed frame's backing
        // ArrayBuffer is released immediately.
        const remainder = Buffer.from(frame.subarray(frameBytes));
        stdoutChunks = [remainder];
        stdoutBytes = remainder.length;
      }
      const current = pending;
      pending = null;
      if (status !== 0) {
        current.reject(
          new Error(`PDF extraction failed: ${payload.trim().slice(0, 2000)}`),
        );
        return;
      }
      try {
        current.resolve(parseExtractedPages(JSON.parse(payload) as unknown));
      } catch (error) {
        current.reject(
          error instanceof Error
            ? error
            : new Error("PDF extraction returned invalid JSON"),
        );
      }
    });
    proc.stdin?.on("error", () => {});
    proc.on("error", (error) => {
      if (child === proc) teardown(error);
    });
    proc.on("close", (code) => {
      if (child === proc) {
        teardown(new Error(`worker exited with code ${code ?? "null"}`));
      }
    });
    return proc;
  };

  const extractOne = (bytes: Buffer): Promise<ExtractedPage[]> =>
    new Promise((resolve, reject) => {
      const proc = ensureChild();
      pending = { resolve, reject };
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(bytes.byteLength, 0);
      proc.stdin?.write(header);
      proc.stdin?.write(bytes);
    });

  const extract: PageExtractor = (bytes) => {
    const task = serial.then(async () => {
      try {
        return await extractOne(bytes);
      } finally {
        if (bytes.byteLength > WORKER_RECYCLE_PDF_BYTES) teardown();
      }
    });
    serial = task.then(
      () => {},
      () => {},
    );
    return task;
  };

  const close = async () => {
    await serial;
    const proc = child;
    if (!proc) return;
    child = null;
    await new Promise<void>((resolve) => {
      proc.once("close", () => resolve());
      proc.stdin?.end();
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
        resolve();
      }, 1000).unref();
    });
  };

  return { extract, close };
}

export type PdfInspectionRequest = {
  pages: number[];
  headings: string[];
  startPage: number;
  endPage: number;
};

export async function inspectDocumentPdf(
  bytes: Buffer,
  request: PdfInspectionRequest,
  options: PdfScriptOptions = {},
): Promise<PdfEvidence> {
  const body = await runPythonPdfScript(bytes, {
    scriptName: "inspect_pdf.py",
    args: [JSON.stringify(request)],
    label: "PDF inspection",
    defaultMaxBufferBytes: 8 * 1024 * 1024,
    options,
  });
  const parsed = body as Partial<PdfEvidence> | null;
  if (
    !parsed ||
    typeof parsed.pageCount !== "number" ||
    !Array.isArray(parsed.pages) ||
    !Array.isArray(parsed.occurrences)
  )
    throw new Error("PDF inspection returned invalid layout evidence");
  return parsed as PdfEvidence;
}
