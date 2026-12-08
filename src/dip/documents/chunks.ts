import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import type { PrismaClient, Prisma } from "../../generated/prisma/client";
import {
  DOCUMENT_CHUNK_BATCH_SIZE,
  DOCUMENT_CHUNK_OVERLAP,
  DOCUMENT_CHUNK_SIZE,
} from "../constants";
import { createDocumentChunks, listDocumentChunks } from "../db/index";

// shortcut: character bounds are not token bounds; use the model tokenizer if a provider rejects these passages.
const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: DOCUMENT_CHUNK_SIZE,
  chunkOverlap: DOCUMENT_CHUNK_OVERLAP,
});

export const splitDocumentPage = (text: string) =>
  splitter.splitText(text.trim());

type BuiltDocumentChunk = {
  pageNo: number;
  chunkNo: number;
  text: string;
};

export async function buildDocumentChunks(
  pages: { pageNo: number; text: string }[],
): Promise<BuiltDocumentChunk[]> {
  const result: BuiltDocumentChunk[] = [];
  for (const page of pages) {
    const chunks = await splitDocumentPage(page.text);
    for (const [index, text] of chunks.entries()) {
      result.push({ pageNo: page.pageNo, chunkNo: index + 1, text });
    }
  }
  return result;
}

export async function ensureDocumentChunks(
  prisma: PrismaClient | Prisma.TransactionClient,
  contentId: string,
  pages: { pageNo: number; text: string }[],
) {
  const existing = await listDocumentChunks(prisma, contentId);
  const storedPages = new Set(existing.map((chunk) => chunk.pageNo));
  let added = false;
  let pending: Prisma.DocumentChunkCreateManyInput[] = [];
  const flush = async () => {
    if (!pending.length) return;
    await createDocumentChunks(prisma, pending);
    pending = [];
    added = true;
  };
  for (const page of pages) {
    if (storedPages.has(page.pageNo)) continue;
    const chunks = await splitDocumentPage(page.text);
    if (!chunks.length) continue;
    // shortcut: an unusually large single page can exceed the batch size; split it only if database limits require it.
    if (pending.length + chunks.length > DOCUMENT_CHUNK_BATCH_SIZE)
      await flush();
    pending.push(
      ...chunks.map((text, index) => ({
        contentId,
        pageNo: page.pageNo,
        chunkNo: index + 1,
        text,
      })),
    );
  }
  await flush();
  if (!added) return existing;
  return listDocumentChunks(prisma, contentId);
}
