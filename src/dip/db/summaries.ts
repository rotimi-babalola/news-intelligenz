import type { Prisma } from "../../generated/prisma/client";
import type { Client } from "./client";

export function findReaderSummary(client: Client, key: string) {
  return client.readerSummary.findUnique({ where: { key } });
}

export function saveReaderSummary(
  client: Client,
  {
    key,
    kind,
    language,
    summary,
  }: {
    key: string;
    kind: string;
    language: string;
    summary: Prisma.InputJsonValue;
  },
) {
  return client.readerSummary.upsert({
    where: { key },
    create: { key, kind, language, summary },
    update: { summary },
  });
}
