import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { canonicalArticleUrl } from "../identity";
import { textHash } from "../extract/index";
import { captureVersion } from "../versioning";

type Client = PrismaClient | Prisma.TransactionClient;

type StoreOutcome =
  | { stored: true; versionNo: number }
  | { stored: false; reason: "unchanged" | string };

// Restart-safe single-transaction store: identity learned during extraction
// (the redirect-resolved final URL) is reconciled before any write; text that
// matches the latest version does not create another version.
export async function storeExtractedText(
  client: Client,
  args: {
    publicationId: string;
    publisher: string;
    finalUrl: string;
    text: string;
  },
): Promise<StoreOutcome> {
  const canonicalFinal = canonicalArticleUrl(args.finalUrl);
  if (canonicalFinal) {
    const clash = await client.publicationIdentifier.findUnique({
      where: {
        publisher_kind_value: {
          publisher: args.publisher,
          kind: "url",
          value: canonicalFinal,
        },
      },
      select: { publicationId: true },
    });
    if (clash && clash.publicationId !== args.publicationId) {
      await client.publication.update({
        where: { id: args.publicationId },
        data: {
          extractionError:
            "Final article URL belongs to another publication; kept original link",
        },
      });
      return { stored: false, reason: "final-url-conflict" };
    }
  }
  const hash = textHash(args.text);
  const latest = await client.publicationVersion.findFirst({
    where: { publicationId: args.publicationId },
    orderBy: [{ versionNo: "desc" }],
    select: { versionNo: true, textHash: true },
  });
  const latestVersion = latest
    ? { versionNo: latest.versionNo, contentHash: latest.textHash ?? "" }
    : null;
  const outcome = await captureVersion(true, latestVersion, hash, {
    // The publication exists; only its version can be new.
    createRecord: async () => {},
    createVersion: (versionNo) =>
      client.publicationVersion.create({
        data: {
          publicationId: args.publicationId,
          versionNo,
          text: args.text,
          textHash: hash,
          finalUrl: args.finalUrl,
        },
      }),
    latestVersion: async () => {
      const current = await client.publicationVersion.findFirst({
        where: { publicationId: args.publicationId },
        orderBy: [{ versionNo: "desc" }],
        select: { versionNo: true, textHash: true },
      });
      return current
        ? { versionNo: current.versionNo, contentHash: current.textHash ?? "" }
        : null;
    },
    updateRecord: () =>
      client.publication.update({
        where: { id: args.publicationId },
        data: { contentAvailability: "full_text", extractionError: null },
      }),
    afterVersion: async () => {
      if (!canonicalFinal) return;
      await client.publicationIdentifier.upsert({
        where: {
          publisher_kind_value: {
            publisher: args.publisher,
            kind: "url",
            value: canonicalFinal,
          },
        },
        create: {
          publisher: args.publisher,
          kind: "url",
          value: canonicalFinal,
          publicationId: args.publicationId,
        },
        update: {},
      });
    },
  });
  if (!outcome.versionAdded) return { stored: false, reason: "unchanged" };
  return { stored: true, versionNo: (latest?.versionNo ?? 0) + 1 };
}

export function recordExtractionFailure(
  client: Client,
  publicationId: string,
  reason: string,
) {
  return client.publication.update({
    where: { id: publicationId },
    data: { extractionError: reason.slice(0, 2000) },
  });
}
