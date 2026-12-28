import { fetchProviderJson } from "../../provider-http";
import { DIP_API_BASE_URL, DIP_API_TIMEOUT_MS } from "../constants";
import { TerminalPageError } from "./pages";
import type { PageParams, VorgangPage } from "./types";

export async function fetchDipJson(
  url: string,
  {
    apiKey,
    endpoint,
    context,
    allowNotFound = false,
  }: {
    apiKey: string;
    endpoint: string;
    context?: string;
    allowNotFound?: boolean;
  },
): Promise<unknown> {
  const label = context ? `DIP ${endpoint} [${context}]` : `DIP ${endpoint}`;
  return fetchProviderJson(url, {
    init: { headers: { Authorization: `ApiKey ${apiKey}` } },
    label,
    timeoutMs: DIP_API_TIMEOUT_MS,
    secrets: [apiKey],
    allowNotFound,
    httpError: (message, status) =>
      status >= 400 && status < 500
        ? new TerminalPageError(message)
        : new Error(message),
  });
}

export async function fetchDipPage(
  apiKey: string,
  endpoint: string,
  {
    wahlperiode,
    aktualisiertStart,
    aktualisiertEnd,
    cursor,
    vorgangIds,
  }: PageParams,
): Promise<VorgangPage> {
  // The API names its filters f.wahlperiode etc.; URLSearchParams encodes
  // the dots literally, which the endpoint accepts.
  const query = new URLSearchParams({ format: "json" });
  query.set("f.wahlperiode", String(wahlperiode));
  for (const id of vorgangIds ?? []) query.append("f.vorgang", id);
  if (aktualisiertStart) query.set("f.aktualisiert.start", aktualisiertStart);
  if (aktualisiertEnd) query.set("f.aktualisiert.end", aktualisiertEnd);
  if (cursor) query.set("cursor", cursor);
  const context = [
    `term=${wahlperiode}`,
    vorgangIds?.length ? `vorgangIds=${vorgangIds.length}` : null,
    cursor ? "paginated" : null,
  ]
    .filter(Boolean)
    .join(" ");
  const rawBody = await fetchDipJson(
    `${DIP_API_BASE_URL}${endpoint}?${query}`,
    {
      apiKey,
      endpoint,
      context,
    },
  );
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new Error(
      `DIP ${endpoint} [${context}] returned an unexpected payload`,
    );
  }
  const body = rawBody as {
    documents?: unknown;
    cursor?: unknown;
    numFound?: unknown;
  };
  if (!Array.isArray(body.documents) || typeof body.cursor !== "string") {
    throw new Error(
      `DIP ${endpoint} [${context}] returned an unexpected payload`,
    );
  }
  return {
    documents: body.documents,
    cursor: body.cursor,
    numFound: typeof body.numFound === "number" ? body.numFound : 0,
  };
}
