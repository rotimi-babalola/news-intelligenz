import { isIP } from "node:net";
import { isLocalRequest, type HeaderReader } from "./access-policy";

type TrustedProxyMode = "traefik" | "cloudflare" | "none";

const UNKNOWN_CLIENT = "unknown";
const LOCAL_CLIENT = "local";
const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;
const BRACKETED_IPV6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/;

function isValidPort(rawPort: string | undefined): boolean {
  if (rawPort === undefined) return true;
  const port = Number.parseInt(rawPort, 10);
  return Number.isInteger(port) && port >= 0 && port <= 65_535;
}

type Ipv6Hextets = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

function toIpv6Hextets(values: number[]): Ipv6Hextets | null {
  return values.length === 8 ? (values as Ipv6Hextets) : null;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number.parseInt(part, 10);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function parseIpv6Group(group: string): number | null {
  if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
  return Number.parseInt(group, 16);
}

function expandIpv6Hextets(ip: string): Ipv6Hextets | null {
  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const hextets: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(token);
        if (!octets) return null;
        hextets.push(
          (octets[0] << 8) | octets[1],
          (octets[2] << 8) | octets[3],
        );
      } else {
        const value = parseIpv6Group(token);
        if (value === null) return null;
        hextets.push(value);
      }
    }
    return hextets;
  };

  if (doubleColonParts.length === 1) {
    const full = parseSide(doubleColonParts[0] ?? "");
    return full ? toIpv6Hextets(full) : null;
  }

  const left = parseSide(doubleColonParts[0] ?? "");
  const right = parseSide(doubleColonParts[1] ?? "");
  if (!left || !right) return null;
  const zerosNeeded = 8 - left.length - right.length;
  if (zerosNeeded < 1) return null;
  return toIpv6Hextets([
    ...left,
    ...Array<number>(zerosNeeded).fill(0),
    ...right,
  ]);
}

function formatHextet(value: number): string {
  return value.toString(16).padStart(4, "0");
}

function stripPortAndBrackets(trimmed: string): string | null {
  if (trimmed.startsWith("[")) {
    const match = BRACKETED_IPV6.exec(trimmed);
    if (!match || !isValidPort(match[2])) return null;
    const inner = match[1] ?? "";
    return isIP(inner) === 6 ? inner : null;
  }
  const v4Match = IPV4_WITH_PORT.exec(trimmed);
  if (v4Match) {
    if (!isValidPort(v4Match[2])) return null;
    const inner = v4Match[1] ?? "";
    return isIP(inner) === 4 ? inner : null;
  }
  return trimmed;
}

export function readTrustedProxyMode(
  env: Record<string, string | undefined> = process.env,
): TrustedProxyMode {
  const raw = env.READER_TRUSTED_PROXY_MODE?.trim().toLowerCase();
  if (raw === "cloudflare" || raw === "none" || raw === "traefik") {
    return raw;
  }
  return "traefik";
}

function normalizeIpInternal(
  raw: string | null | undefined,
  maskIpv6: boolean,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const candidate = stripPortAndBrackets(trimmed);
  if (!candidate) return null;

  const version = isIP(candidate);
  if (version === 4) {
    return candidate;
  }
  if (version !== 6) {
    return null;
  }

  const hextets = expandIpv6Hextets(candidate);
  if (!hextets) return null;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;

  // Convert IPv4-mapped IPv6 addresses (::ffff:a.b.c.d and hex form) to
  // canonical dotted-quad IPv4 so both representations share one bucket.
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xffff
  ) {
    return `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
  }

  if (!maskIpv6) {
    return candidate;
  }

  // Mask IPv6 addresses to their canonical /64 prefix so host rotation
  // within one allocation shares a single rate-limit and concurrency bucket.
  return `${formatHextet(h0)}:${formatHextet(h1)}:${formatHextet(h2)}:${formatHextet(h3)}::/64`;
}

export function normalizeClientIp(raw: string | null | undefined): string {
  return normalizeIpInternal(raw, true) ?? UNKNOWN_CLIENT;
}

function rightmostForwardedFor(headers: HeaderReader): string | undefined {
  return headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
}

function realIpHeader(headers: HeaderReader): string | undefined {
  return headers.get("x-real-ip")?.trim() || undefined;
}

function rawForwardedIp(
  headers: HeaderReader,
  env: Record<string, string | undefined>,
): string | undefined {
  const mode = readTrustedProxyMode(env);
  if (mode === "none") return undefined;

  if (mode === "cloudflare") {
    const cfIp = headers.get("cf-connecting-ip")?.trim() || undefined;
    if (cfIp) return cfIp;
  }

  return rightmostForwardedFor(headers) ?? realIpHeader(headers);
}

// Extracts the real client IP (unmasked IPv6) for external verification APIs
// such as Turnstile Siteverify; returns undefined when unavailable or disabled.
export function extractClientIp(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const candidate = rawForwardedIp(headers, env);
  return candidate
    ? (normalizeIpInternal(candidate, false) ?? undefined)
    : undefined;
}

export function extractClientKey(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): string {
  const mode = readTrustedProxyMode(env);
  if (mode === "none") return LOCAL_CLIENT;

  const candidate = rawForwardedIp(headers, env);
  if (candidate) return normalizeClientIp(candidate);

  return isLocalRequest(headers) ? LOCAL_CLIENT : UNKNOWN_CLIENT;
}
