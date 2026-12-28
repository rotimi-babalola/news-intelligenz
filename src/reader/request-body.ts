export const MAX_READER_JSON_BODY_BYTES = 16 * 1024;

type BoundedBodyBytesResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "too_large" | "invalid_body" };

type BoundedJsonBodyResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: "too_large" | "invalid_json" };

type BoundedFormDataResult =
  | { ok: true; data: FormData }
  | { ok: false; reason: "too_large" | "invalid_form" };

// Checks both Content-Length and streamed bytes before parsing so absent or
// under-reported Content-Length headers cannot bypass the cap.
async function readBoundedBodyBytes(
  request: Request,
  maxBytes = MAX_READER_JSON_BODY_BYTES,
): Promise<BoundedBodyBytesResult> {
  const declaredLength = request.headers.get("content-length")?.trim();
  if (declaredLength && /^\d+$/.test(declaredLength)) {
    if (BigInt(declaredLength) > BigInt(maxBytes)) {
      return { ok: false, reason: "too_large" };
    }
  }

  if (!request.body) {
    return { ok: false, reason: "invalid_body" };
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    reader = request.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid_body" };
  } finally {
    reader?.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, reason: "invalid_body" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes: combined };
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes = MAX_READER_JSON_BODY_BYTES,
): Promise<BoundedJsonBodyResult> {
  const raw = await readBoundedBodyBytes(request, maxBytes);
  if (!raw.ok) {
    return {
      ok: false,
      reason: raw.reason === "too_large" ? "too_large" : "invalid_json",
    };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes);
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}

export async function readBoundedFormData(
  request: Request,
  maxBytes = MAX_READER_JSON_BODY_BYTES,
): Promise<BoundedFormDataResult> {
  const raw = await readBoundedBodyBytes(request, maxBytes);
  if (!raw.ok) {
    return {
      ok: false,
      reason: raw.reason === "too_large" ? "too_large" : "invalid_form",
    };
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    const data = await new Response(Buffer.from(raw.bytes), {
      headers: { "content-type": contentType },
    }).formData();
    return { ok: true, data };
  } catch {
    return { ok: false, reason: "invalid_form" };
  }
}
