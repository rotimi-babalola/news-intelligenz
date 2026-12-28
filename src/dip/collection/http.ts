import { RateLimitedError, parseRetryAfterMs } from "../../jobs/index";
import {
  formatFetchFailure,
  readProviderErrorDetail,
} from "../../provider-error";
import { TerminalPageError } from "./pages";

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
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `ApiKey ${apiKey}` },
    });
  } catch (cause) {
    throw new Error(`${label} request failed: ${formatFetchFailure(cause)}`, {
      cause,
    });
  }
  if (allowNotFound && response.status === 404) return null;
  if (!response.ok) {
    const detail = await readProviderErrorDetail(response);
    const base = `${label} responded ${response.status}`;
    const message = detail ? `${base} (${detail})` : base;
    if (response.status === 429)
      throw new RateLimitedError(
        message,
        parseRetryAfterMs(response.headers.get("retry-after")) ?? 60_000,
      );
    if (response.status >= 400 && response.status < 500)
      throw new TerminalPageError(message);
    throw new Error(message);
  }
  try {
    return (await response.json()) as unknown;
  } catch (cause) {
    throw new Error(`${label} returned non-JSON response`, { cause });
  }
}
