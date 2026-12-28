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
  const [a, b, c, d] = octets;
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return null;
  }
  return [a, b, c, d];
}

function parseIpv6Group(group: string): number | null {
  if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
  return Number.parseInt(group, 16);
}

function expandIpv6Hextets(ip: string): number[] | null {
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
    return full && full.length === 8 ? full : null;
  }

  const left = parseSide(doubleColonParts[0] ?? "");
  const right = parseSide(doubleColonParts[1] ?? "");
  if (!left || !right) return null;
  const zerosNeeded = 8 - left.length - right.length;
  if (zerosNeeded < 1) return null;
  return [...left, ...Array<number>(zerosNeeded).fill(0), ...right];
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

export function normalizeClientIp(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return UNKNOWN_CLIENT;

  const candidate = stripPortAndBrackets(trimmed);
  if (!candidate) return UNKNOWN_CLIENT;

  const version = isIP(candidate);
  if (version === 4) {
    return candidate;
  }
  if (version !== 6) {
    return UNKNOWN_CLIENT;
  }

  const hextets = expandIpv6Hextets(candidate);
  if (!hextets || hextets.length !== 8) return UNKNOWN_CLIENT;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  if (
    h0 === undefined ||
    h1 === undefined ||
    h2 === undefined ||
    h3 === undefined ||
    h4 === undefined ||
    h5 === undefined ||
    h6 === undefined ||
    h7 === undefined
  ) {
    return UNKNOWN_CLIENT;
  }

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

  // Mask IPv6 addresses to their canonical /64 prefix so host rotation
  // within one allocation shares a single rate-limit and concurrency bucket.
  return `${formatHextet(h0)}:${formatHextet(h1)}:${formatHextet(h2)}:${formatHextet(h3)}::/64`;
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

export function extractClientKey(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): string {
  const mode = readTrustedProxyMode(env);
  if (mode === "none") return LOCAL_CLIENT;

  if (mode === "cloudflare") {
    const cfIp = headers.get("cf-connecting-ip")?.trim() || undefined;
    if (cfIp) return normalizeClientIp(cfIp);
  }

  const candidate = rightmostForwardedFor(headers) ?? realIpHeader(headers);
  if (candidate) return normalizeClientIp(candidate);

  return isLocalRequest(headers) ? LOCAL_CLIENT : UNKNOWN_CLIENT;
}
