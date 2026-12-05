import dns from "node:dns/promises";
import { isIP } from "node:net";

/**
 * workflow-reporting §16.3 — the SSRF posture. Webhook endpoints are
 * operator-controlled outbound requests, so the target must be public HTTPS
 * at BOTH validation time and connect time. DNS answers are never trusted
 * once: the transport re-resolves on every transmission and validates every
 * candidate address before Node is allowed to connect to it.
 */

export class WebhookSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookSsrfError";
  }
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type WebhookDnsResolver = (
  hostname: string,
) => Promise<readonly ResolvedAddress[]>;

export interface PublicWebhookTarget {
  url: URL;
  hostname: string;
  port: number;
  addresses: readonly ResolvedAddress[];
}

const BLOCKED_V4: readonly [number, number][] = [
  [0x00000000, 0xff000000], // 0.0.0.0/8 — this host / unspecified
  [0x0a000000, 0xff000000], // 10/8 — private
  [0x64400000, 0xffc00000], // 100.64/10 — CGNAT
  [0x7f000000, 0xff000000], // 127/8 — loopback
  [0xa9fe0000, 0xffff0000], // 169.254/16 — link-local
  [0xac100000, 0xfff00000], // 172.16/12 — private
  [0xc0000000, 0xffffff00], // 192.0.0/24 — IETF protocol assignments
  [0xc0000200, 0xffffff00], // 192.0.2/24 — documentation
  [0xc0586300, 0xffffff00], // 192.88.99/24 — deprecated relay
  [0xc0a80000, 0xffff0000], // 192.168/16 — private
  [0xc6120000, 0xfffe0000], // 198.18/15 — benchmarking
  [0xc6336400, 0xffffff00], // 198.51.100/24 — documentation
  [0xcb007100, 0xffffff00], // 203.0.113/24 — documentation
  [0xe0000000, 0xf0000000], // 224/4 — multicast
  [0xf0000000, 0xf0000000], // 240/4 — reserved/broadcast
];

function parseIpv4(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

/** Parse dotted-quad IPv4 embedded at the end of an IPv6 group string. */
function parseEmbeddedIpv4(part: string): [number, number] | undefined {
  const value = parseIpv4(part);
  if (value === undefined) return undefined;
  return [(value >>> 16) & 0xffff, value & 0xffff];
}

/** Parse an IPv6 address to eight 16-bit groups; undefined on malformed input. */
function parseIpv6(ip: string): number[] | undefined {
  if (ip.includes("%")) return undefined; // zone ids are link-local addressing
  const halves = ip.split("::");
  if (halves.length > 2) return undefined;
  const parseSide = (side: string): number[] | undefined => {
    if (side === "") return [];
    const raw = side.split(":");
    const out: number[] = [];
    for (let index = 0; index < raw.length; index += 1) {
      const part = raw[index]!;
      if (part.includes(".")) {
        if (index !== raw.length - 1) return undefined;
        const embedded = parseEmbeddedIpv4(part);
        if (embedded === undefined) return undefined;
        out.push(...embedded);
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return undefined;
      out.push(Number.parseInt(part, 16));
    }
    return out;
  };
  const left = parseSide(halves[0] ?? "");
  if (left === undefined) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const right = parseSide(halves[1] ?? "");
  if (right === undefined) return undefined;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return undefined;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function embeddedV4FromIpv6(groups: readonly number[]): number | undefined {
  // ::ffff:a.b.c.d — the mapped form MUST inherit the embedded v4 posture.
  // NAT64/6to4/Teredo remain transition forms and are refused as IPv6
  // below even when their embedded destination is numerically public.
  if (
    groups.length === 8 &&
    groups.slice(0, 5).every((group) => group === 0) &&
    groups[5] === 0xffff
  ) {
    return (((groups[6] ?? 0) << 16) | (groups[7] ?? 0)) >>> 0;
  }
  return undefined;
}

function isPublicIpv4Value(value: number): boolean {
  return !BLOCKED_V4.some(
    ([network, mask]) => (value & mask) >>> 0 === network,
  );
}

function isPublicIpv6Groups(groups: readonly number[]): boolean {
  const embedded = embeddedV4FromIpv6(groups);
  if (embedded !== undefined) return isPublicIpv4Value(embedded);
  const first = groups[0] ?? 0;
  if (groups.every((group) => group === 0)) return false; // :: unspecified
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) {
    return false; // ::1 loopback
  }
  if ((first & 0xff00) === 0xff00) return false; // ff00/8 multicast
  if ((first & 0xfe00) === 0xfc00) return false; // fc00/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80/10 link-local
  if (first === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (first === 0x2001 && groups[1] === 0x0000) return false; // Teredo transition
  if (first === 0x2002) return false; // 6to4 transition
  if (first === 0x0064 && groups[1] === 0xff9b) return false; // local-use NAT64
  if (first === 0x0100) return false; // 100::/64-ish discard/transition space
  // Deprecated v4-compatible ::/96 and the unspecified remainder of the
  // special-purpose space are refuse-by-default: a public-global endpoint is
  // the contract, and transition forms are SSRF bypass material.
  if (groups.slice(0, 6).every((group) => group === 0)) return false;
  return true;
}

/** True only for a globally routable public unicast address. */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = parseIpv4(address);
    return value !== undefined && isPublicIpv4Value(value);
  }
  if (family === 6) {
    const groups = parseIpv6(address);
    return groups !== undefined && isPublicIpv6Groups(groups);
  }
  return false;
}

export function assertPublicIpAddress(address: string): void {
  if (!isPublicIpAddress(address)) {
    throw new WebhookSsrfError(
      "webhook endpoint resolves to a non-public or otherwise forbidden address",
    );
  }
}

function stripIpv6Brackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

/** Syntactic target validation shared by create/patch and transmission. */
export function parsePublicWebhookUrl(raw: string): {
  url: URL;
  hostname: string;
  port: number;
} {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookSsrfError("webhook endpoint must be a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new WebhookSsrfError("webhook endpoint must use public https:");
  }
  if (url.username !== "" || url.password !== "") {
    throw new WebhookSsrfError("webhook endpoint must not carry userinfo");
  }
  const hostname = stripIpv6Brackets(url.hostname).toLowerCase();
  if (hostname === "") {
    throw new WebhookSsrfError("webhook endpoint must carry a host");
  }
  if (hostname.includes("%")) {
    throw new WebhookSsrfError("webhook endpoint host is invalid");
  }
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) assertPublicIpAddress(hostname);
  const port = url.port === "" ? 443 : Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new WebhookSsrfError("webhook endpoint port is invalid");
  }
  return { url, hostname, port };
}

export const defaultWebhookDnsResolver: WebhookDnsResolver = async (
  hostname,
) => {
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    return [{ address: hostname, family: literalFamily as 4 | 6 }];
  }
  const rows = await dns.lookup(hostname, { all: true, verbatim: true });
  return rows
    .filter((row) => row.family === 4 || row.family === 6)
    .map((row) => ({
      address: row.address,
      family: row.family as 4 | 6,
    }));
};

/**
 * Validation-time resolution proof: EVERY answer must be public. A mixed
 * answer set is refused rather than filtered — filtering would let a rebind
 * race leave only the private answer for a later resolution.
 */
export async function validatePublicWebhookTarget(
  raw: string,
  resolver: WebhookDnsResolver = defaultWebhookDnsResolver,
): Promise<PublicWebhookTarget> {
  const parsed = parsePublicWebhookUrl(raw);
  let addresses: readonly ResolvedAddress[];
  try {
    addresses = await resolver(parsed.hostname);
  } catch (error) {
    throw new WebhookSsrfError(
      `webhook endpoint host could not be resolved: ${
        error instanceof Error ? error.message : "resolution failed"
      }`,
    );
  }
  if (addresses.length === 0) {
    throw new WebhookSsrfError("webhook endpoint host returned no addresses");
  }
  const unique = new Map<string, ResolvedAddress>();
  for (const address of addresses) {
    assertPublicIpAddress(address.address);
    unique.set(`${address.family}:${address.address}`, address);
  }
  return { ...parsed, addresses: [...unique.values()] };
}
