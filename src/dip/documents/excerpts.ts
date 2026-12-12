export type DocumentMetadataOnlyReasonCode =
  | "unconfirmed-issuer"
  | "institution-mismatch"
  | "unconfirmed-type"
  | "missing-number"
  | "missing-https";

export function readMetadataText(
  metadata: unknown,
  key: string,
): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata))
    return null;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

type ReferenceEvidence = {
  institution: string | null;
  documentType: string | null;
  documentNumber: string | null;
  pdfUrl: string | null;
  metadata: unknown;
};

export function classifyDocumentReference(reference: ReferenceEvidence) {
  const issuer = readMetadataText(reference.metadata, "herausgeber");
  const type = readMetadataText(reference.metadata, "dokumentart");
  if (issuer !== "BT" && issuer !== "BR")
    return {
      status: "metadata-only" as const,
      reasonCode: "unconfirmed-issuer" as const,
      reason: "Unconfirmed official issuer",
    };
  if (reference.institution !== issuer)
    return {
      status: "metadata-only" as const,
      reasonCode: "institution-mismatch" as const,
      reason: "Issuer and step institution differ",
    };
  if (
    (type !== "Drucksache" && type !== "Plenarprotokoll") ||
    reference.documentType !== type
  )
    return {
      status: "metadata-only" as const,
      reasonCode: "unconfirmed-type" as const,
      reason: "Unconfirmed document type",
    };
  if (!reference.documentNumber?.trim())
    return {
      status: "metadata-only" as const,
      reasonCode: "missing-number" as const,
      reason: "Missing document number",
    };
  try {
    if (!reference.pdfUrl || new URL(reference.pdfUrl).protocol !== "https:")
      throw new Error("Invalid source link");
  } catch {
    return {
      status: "metadata-only" as const,
      reasonCode: "missing-https" as const,
      reason: "Missing original HTTPS link",
    };
  }
  const prefix = issuer === "BT" ? "BT" : "BR";
  return {
    status: "excerpt-eligible" as const,
    reason: "Confirmed official parliamentary document",
    source: "Deutscher Bundestag/Bundesrat – DIP",
    document: `${prefix}-${type === "Drucksache" ? "Drs." : "PlPr."} ${reference.documentNumber.trim()}`,
    originalUrl: reference.pdfUrl,
  };
}

export function readDocumentExcerpt(
  reference: ReferenceEvidence,
  page: number | null,
  text: string | null,
) {
  const classification = classifyDocumentReference(reference);
  if (classification.status === "metadata-only") return classification;
  if (!Number.isInteger(page) || page === null || page < 1 || !text)
    return {
      status: "metadata-only" as const,
      reason: "No page-scoped excerpt",
    };
  return {
    ...classification,
    page,
    text,
    changes: "Text extracted from PDF and excerpted",
  };
}
