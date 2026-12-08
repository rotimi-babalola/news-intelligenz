"""Extract per-page text from a PDF on stdin and print it as JSON on stdout.

Used by src/dip/documents/pdf.ts, which passes the fetched bytes on stdin so no
temporary file is needed. Requires PyMuPDF (`python3 -m pip install pymupdf`).

Modes:
  - Default (no args): reads one PDF until EOF and writes JSON to stdout:
    {"pageCount": <n>, "pages": [{"page": 1, "text": "..."}, ...]}
  - Worker (`--worker`): persistent length-prefixed binary loop on stdin/stdout
    so a drain pays Python + PyMuPDF startup once instead of once per PDF.
    Request frame:  4-byte big-endian uint32 length + PDF bytes
    Response frame: 1-byte status (0=ok, 1=error) + 4-byte uint32 length + UTF-8 payload
"""

import gc
import json
import struct
import sys

try:
    import pymupdf
except ImportError:  # PyMuPDF < 1.24 exposes the same API as `fitz`
    try:
        import fitz as pymupdf
    except ImportError:
        sys.stderr.write(
            "pymupdf is not installed; run `python3 -m pip install pymupdf`\n"
        )
        sys.exit(3)


def extract_pages(data: bytes) -> dict:
    if not data:
        raise ValueError("no PDF bytes on stdin")
    try:
        document = pymupdf.open(stream=data, filetype="pdf")
    except Exception as exc:  # malformed or encrypted input
        raise ValueError(f"cannot read PDF: {exc}") from exc
    try:
        pages = [
            {"page": number, "text": page.get_text("text")}
            for number, page in enumerate(document, start=1)
        ]
    finally:
        document.close()
    return {"pageCount": len(pages), "pages": pages}


def read_exact(stream, size: int) -> bytes:
    chunks = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def run_worker() -> int:
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    while True:
        header = read_exact(stdin, 4)
        if not header:
            return 0
        if len(header) < 4:
            return 4
        (length,) = struct.unpack(">I", header)
        data = read_exact(stdin, length)
        if len(data) < length:
            return 4
        try:
            payload = json.dumps(extract_pages(data)).encode("utf-8")
            stdout.write(struct.pack(">BI", 0, len(payload)))
            stdout.write(payload)
            stdout.flush()
        except Exception as exc:
            err = str(exc).encode("utf-8")
            stdout.write(struct.pack(">BI", 1, len(err)))
            stdout.write(err)
            stdout.flush()
        finally:
            large = length > 50_000_000
            del data
            if large:
                gc.collect()


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] == "--worker":
        return run_worker()
    data = sys.stdin.buffer.read()
    try:
        result = extract_pages(data)
    except ValueError as exc:
        sys.stderr.write(f"{exc}\n")
        return 4
    sys.stdout.write(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
