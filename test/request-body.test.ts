import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_READER_JSON_BODY_BYTES,
  readBoundedJsonBody,
} from "../src/reader/request-body.js";

function jsonRequest(
  body: BodyInit | null,
  headers: Record<string, string> = {},
) {
  return new Request("http://localhost:3000/api/select", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

test("readBoundedJsonBody accepts valid JSON up to exactly 16 KB", async () => {
  const prefix = '{"q":"';
  const suffix = '"}';
  const paddingLength =
    MAX_READER_JSON_BODY_BYTES - Buffer.byteLength(prefix + suffix, "utf8");
  const exact = `${prefix}${"a".repeat(paddingLength)}${suffix}`;
  assert.equal(Buffer.byteLength(exact, "utf8"), MAX_READER_JSON_BODY_BYTES);

  const result = await readBoundedJsonBody(jsonRequest(exact));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.data, { q: "a".repeat(paddingLength) });
  }
});

test("readBoundedJsonBody rejects oversized Content-Length without reading stream", async () => {
  for (const contentLength of [
    String(MAX_READER_JSON_BODY_BYTES + 1),
    "99999999999999999999999999999999",
  ]) {
    const req = new Request("http://localhost:3000/api/select", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": contentLength,
      },
      body: JSON.stringify({ q: "tiny" }),
    });
    const result = await readBoundedJsonBody(req);
    assert.deepEqual(result, { ok: false, reason: "too_large" }, contentLength);
    assert.equal(req.bodyUsed, false, contentLength);
  }
});

test("readBoundedJsonBody enforces byte cap on streamed body when Content-Length is absent or under-reported", async () => {
  const oversized = JSON.stringify({
    q: "x".repeat(MAX_READER_JSON_BODY_BYTES),
  });
  const encoded = new TextEncoder().encode(oversized);

  // Absent Content-Length
  const absentStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded.subarray(0, 8192));
      controller.enqueue(encoded.subarray(8192));
      controller.close();
    },
  });
  const absentReq = new Request("http://localhost:3000/api/select", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: absentStream,
    duplex: "half",
  } as RequestInit);
  assert.deepEqual(await readBoundedJsonBody(absentReq), {
    ok: false,
    reason: "too_large",
  });

  // Under-reported Content-Length
  const spoofedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoded);
      controller.close();
    },
  });
  const spoofedReq = new Request("http://localhost:3000/api/select", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": "10",
    },
    body: spoofedStream,
    duplex: "half",
  } as RequestInit);
  assert.deepEqual(await readBoundedJsonBody(spoofedReq), {
    ok: false,
    reason: "too_large",
  });
});

test("readBoundedJsonBody counts UTF-8 bytes rather than JS string length", async () => {
  // Each '€' is 1 UTF-16 code unit (.length === 1) but 3 UTF-8 bytes.
  const chars = 6_000;
  const payload = JSON.stringify({ q: "€".repeat(chars) });
  assert.ok(payload.length < MAX_READER_JSON_BODY_BYTES);
  assert.ok(Buffer.byteLength(payload, "utf8") > MAX_READER_JSON_BODY_BYTES);

  const result = await readBoundedJsonBody(jsonRequest(payload));
  assert.deepEqual(result, { ok: false, reason: "too_large" });
});

test("readBoundedJsonBody returns invalid_json for null, empty, malformed JSON, and invalid UTF-8", async () => {
  assert.deepEqual(await readBoundedJsonBody(jsonRequest(null)), {
    ok: false,
    reason: "invalid_json",
  });
  assert.deepEqual(await readBoundedJsonBody(jsonRequest("")), {
    ok: false,
    reason: "invalid_json",
  });
  assert.deepEqual(await readBoundedJsonBody(jsonRequest("{bad")), {
    ok: false,
    reason: "invalid_json",
  });

  const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xfd]);
  assert.deepEqual(await readBoundedJsonBody(jsonRequest(invalidUtf8)), {
    ok: false,
    reason: "invalid_json",
  });
});
