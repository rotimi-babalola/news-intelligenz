import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import { BRIEF_ASSEMBLY_VERSION } from "../constants";
import {
  findDocumentChunk,
  findDocumentPage,
  latestDocumentContents,
} from "../db/index";
import {
  isCitedDocumentVariant,
  isCurrentDocumentVariant,
} from "../documents/citation";
import { pdfPageUrl, sourceDocumentUrl } from "../documents/source";
import { sourceStepUrl } from "../proceedings/source";
import { getProceeding } from "../proceedings/timeline";
import type { BriefLanguage, Dossier, Evidence, TimelineStep } from "./types";

type CurrentProceeding = NonNullable<Awaited<ReturnType<typeof getProceeding>>>;

type DocumentVariants = Awaited<ReturnType<typeof latestDocumentContents>>;

export type DocumentVersionSnapshot = {
  referenceId: string;
  byteHash: string;
  pdfUrl: string;
};

export function stepSource(step: TimelineStep) {
  return [
    step.documentDate,
    step.institution,
    step.label,
    step.title,
    step.text,
  ]
    .filter(Boolean)
    .join(" | ");
}

export function stepDate(step: TimelineStep, language: BriefLanguage) {
  return step.documentDate
    ? new Intl.DateTimeFormat(language === "de" ? "de-DE" : "en-GB", {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(step.documentDate))
    : null;
}

export function stepEvidenceId(stepId: string) {
  return `step:${stepId}`;
}

export function pageEvidenceId(referenceId: string, page: number) {
  return `page:${referenceId}:${page}`;
}

export function citationEvidenceId(citation: Evidence["citation"]) {
  return citation.kind === "step"
    ? stepEvidenceId(citation.stepId)
    : pageEvidenceId(citation.referenceId!, citation.page!);
}

function matchesDossier(current: CurrentProceeding, dossier: Dossier) {
  return (
    (current.proceeding?.versionNo ?? null) === dossier.proceedingVersionNo &&
    current.steps.length === dossier.steps.length &&
    current.steps.every(
      (step, i) =>
        step.apiId === dossier.steps[i]?.apiId &&
        step.versionNo === dossier.steps[i]?.versionNo &&
        step.document?.referenceId ===
          dossier.steps[i]?.document?.referenceId &&
        step.document?.pdfUrl === dossier.steps[i]?.document?.pdfUrl,
    )
  );
}

function citedDocumentIds(dossier: Dossier) {
  return [
    ...new Set(
      dossier.evidence.flatMap((hit) =>
        hit.entity === "dokument" ? [hit.document.referenceId] : [],
      ),
    ),
  ];
}

// Captures one consistent view of a proceeding and its cited document variants
// so brief cache-key derivation, evidence collection, and post-generation
// freshness checks all operate on the same snapshot.
export async function createBriefSnapshot(
  prisma: PrismaClient,
  dossier: Dossier,
) {
  const current = await getProceeding(prisma, dossier.apiId);
  if (!current || !matchesDossier(current, dossier))
    throw new Error("Dossier changed; search again before generating a brief");

  const ids = citedDocumentIds(dossier);
  const variants: DocumentVariants = ids.length
    ? await latestDocumentContents(prisma, ids)
    : [];

  return {
    current,

    // Computed before evidence collection: the dossier hits and latest document
    // hashes fully determine the evidence, so a cache hit skips page/chunk reads.
    cacheKey({
      question,
      language,
      providerIdentity,
    }: {
      question: string;
      language: BriefLanguage;
      providerIdentity: string;
    }) {
      return createHash("sha256")
        .update(
          JSON.stringify([
            BRIEF_ASSEMBLY_VERSION,
            question.trim(),
            language,
            providerIdentity,
            dossier.apiId,
            current.proceeding?.versionNo,
            current.steps.map((step) => [
              step.apiId,
              step.versionNo,
              step.document?.referenceId,
              step.document?.pdfUrl,
            ]),
            dossier.evidence.map((hit) =>
              hit.entity === "dokument"
                ? [
                    hit.entity,
                    hit.apiId,
                    hit.versionNo,
                    hit.document.referenceId,
                    hit.document.pdfUrl,
                    hit.page,
                    hit.chunk,
                    hit.passage,
                  ]
                : [hit.entity, hit.apiId, hit.versionNo],
            ),
            variants.map((variant) => [
              variant.referenceId,
              variant.variantNo,
              variant.byteHash,
              variant.requestedUrl,
            ]),
          ]),
        )
        .digest("hex");
    },

    // Only pages that are still the latest variant of the cited document become
    // evidence; the returned identities are rechecked after generation.
    async collectEvidence() {
      const contents = new Map<string, DocumentVariants[number]>();
      for (const variant of variants)
        if (!contents.has(variant.referenceId))
          contents.set(variant.referenceId, variant);
      const evidence: Evidence[] = current.steps.map((step) => ({
        id: stepEvidenceId(step.apiId),
        text: stepSource(step),
        citation: {
          kind: "step",
          stepId: step.apiId,
          url: sourceStepUrl(step.apiId),
        },
      }));
      const documentVersions: DocumentVersionSnapshot[] = [];
      const citedPages = new Set<string>();
      const recordedVersions = new Set<string>();
      for (const hit of dossier.evidence) {
        if (
          hit.entity !== "dokument" ||
          hit.excerpt.status !== "excerpt-eligible" ||
          !hit.page ||
          hit.chunk === null ||
          !hit.passage
        )
          continue;
        const step = current.steps.find(
          (item) =>
            item.apiId === hit.source.apiId &&
            item.document?.referenceId === hit.document.referenceId &&
            item.document.pdfUrl === hit.document.pdfUrl,
        );
        if (!step) continue;
        const variant = contents.get(hit.document.referenceId);
        if (
          !variant ||
          !isCitedDocumentVariant(variant, {
            variantNo: hit.versionNo,
            pdfUrl: hit.document.pdfUrl,
          })
        )
          continue;
        const storedChunk = await findDocumentChunk(
          prisma,
          variant.id,
          hit.page,
          hit.chunk,
        );
        if (storedChunk?.text !== hit.passage) continue;
        const id = pageEvidenceId(hit.document.referenceId, hit.page);
        if (citedPages.has(id)) continue;
        // The citation is the whole page, so the generator sees every chunk of
        // it: one retrieved passage must not hide the page's other relevant facts.
        const page = await findDocumentPage(prisma, variant.id, hit.page);
        if (!recordedVersions.has(hit.document.referenceId)) {
          recordedVersions.add(hit.document.referenceId);
          documentVersions.push({
            referenceId: hit.document.referenceId,
            byteHash: variant.byteHash,
            pdfUrl: hit.document.pdfUrl!,
          });
        }
        citedPages.add(id);
        evidence.push({
          id,
          text: page?.text ?? hit.passage,
          citation: {
            kind: "page",
            stepId: step.apiId,
            referenceId: hit.document.referenceId,
            page: hit.page,
            url: sourceDocumentUrl(hit.document.referenceId, {
              page: hit.page,
              stepId: step.apiId,
            }),
            pdfUrl: pdfPageUrl(hit.document.pdfUrl!, hit.page),
          },
        });
      }
      return { evidence, documentVersions };
    },

    async assertUnchanged(documentVersions: DocumentVersionSnapshot[]) {
      const latest = await getProceeding(prisma, dossier.apiId);
      if (!latest || !matchesDossier(latest, dossier))
        throw new Error("Dossier changed during generation; search again");
      const latestVariants = new Map(
        documentVersions.length
          ? (
              await latestDocumentContents(
                prisma,
                documentVersions.map((item) => item.referenceId),
              )
            ).map((variant) => [variant.referenceId, variant])
          : [],
      );
      for (const { referenceId, byteHash, pdfUrl } of documentVersions) {
        const variant = latestVariants.get(referenceId);
        if (
          !variant ||
          variant.byteHash !== byteHash ||
          !isCurrentDocumentVariant(variant.requestedUrl, pdfUrl)
        )
          throw new Error("Document changed during generation; search again");
      }
    },
  };
}
