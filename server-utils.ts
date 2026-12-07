import net from 'node:net';

export interface OperatorServerEntry {
  id: string;
  name: string;
  kind: 'TACVIEW_ACMI' | 'LOCAL_SIM';
  host?: string;
  port?: number;
  password?: string;
  theaterId: string;
  notes?: string;
}

export interface OperatorWhitelistConfig {
  mode: 'strict' | 'open';
  allowedHosts: string[];
  allowedPorts: number[];
  allowPrivate: boolean;
}

export interface PublicServerEntry {
  id: string;
  name: string;
  kind: OperatorServerEntry['kind'];
  theaterId: string;
  notes?: string;
}

export interface PublicRelayPolicy {
  mode: OperatorWhitelistConfig['mode'];
  allowPrivate: boolean;
}

/**
 * Only the fields a browser needs to render the roster. Host, port and
 * password stay server-side: clients select a server by id and the relay
 * resolves the endpoint from operator configuration.
 */
export function toPublicServerList(servers: OperatorServerEntry[]): PublicServerEntry[] {
  return servers.map((server) => ({
    id: server.id,
    name: server.name,
    kind: server.kind,
    theaterId: server.theaterId,
    ...(server.notes ? { notes: server.notes } : {}),
  }));
}

/** Whitelist patterns and config paths are operator detail; do not publish them. */
export function toPublicRelayPolicy(whitelist: OperatorWhitelistConfig): PublicRelayPolicy {
  return { mode: whitelist.mode, allowPrivate: whitelist.allowPrivate };
}

export function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined) return fallback;
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

export function parseBooleanEnv(raw: string | undefined, fallback = false): boolean {
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (value === 'true' || value === '1' || value === 'yes') return true;
  if (value === 'false' || value === '0' || value === 'no') return false;
  return fallback;
}

/**
 * Sliding-window limiter for stream *attempts* (not just established
 * streams), so connection churn against the upstream is bounded too.
 */
export class AttemptRateLimiter {
  private readonly attemptsByKey = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;

  // Explicit field assignment (not parameter properties): the production
  // server runs under Node's strip-only TypeScript mode, which only allows
  // erasable syntax.
  constructor(limit: number, windowMs: number, maxKeys = 10000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  allow(key: string, now = Date.now()): boolean {
    const cutoff = now - this.windowMs;
    const recent = (this.attemptsByKey.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.attemptsByKey.set(key, recent);
      return false;
    }
    recent.push(now);
    this.attemptsByKey.set(key, recent);
    if (this.attemptsByKey.size > this.maxKeys) {
      // Bound memory under key-spraying: drop expired keys first, then oldest.
      for (const [candidate, times] of this.attemptsByKey) {
        if (this.attemptsByKey.size <= this.maxKeys) break;
        if (times.every((t) => t <= cutoff)) this.attemptsByKey.delete(candidate);
      }
      while (this.attemptsByKey.size > this.maxKeys) {
        const oldest = this.attemptsByKey.keys().next().value;
        if (oldest === undefined) break;
        this.attemptsByKey.delete(oldest);
      }
    }
    return true;
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function matchesIpv4Cidr(ip: string, cidr: string): boolean {
  const [netStr, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32 || netStr === undefined) return false;
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(netStr);
  if (ipInt === null || netInt === null) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

function isPrivateOrRestrictedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared address space
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF special registry
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved
  return false;
}

/** Expand an IPv6 literal to its eight 16-bit groups, or null if unparseable. */
function parseIpv6Groups(ip: string): number[] | null {
  let rest = ip.toLowerCase().split('%')[0]!;
  // IPv4-mapped / compatible tail, e.g. ::ffff:127.0.0.1
  const lastColon = rest.lastIndexOf(':');
  const tail = lastColon >= 0 ? rest.slice(lastColon + 1) : '';
  if (tail.includes('.')) {
    const v4 = ipv4ToInt(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    rest = `${rest.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const halves = rest.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (half: string): number[] | null => {
    if (half === '') return [];
    const groups = half.split(':').map((g) => parseInt(g, 16));
    return groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff) ? null : groups;
  };
  const left = parseHalf(halves[0]!);
  if (left === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseHalf(halves[1]!);
  if (right === null || left.length + right.length > 7) return null;
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateOrRestrictedIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (g === null) return true;
  const [a, b] = g as [number, number, ...number[]];
  const restZero = g.slice(1).every((n) => n === 0);
  if (a === 0 && restZero) return true; // :: unspecified
  if (a === 0 && g[7] === 1 && g.slice(1, 7).every((n) => n === 0)) return true; // ::1 loopback
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d: judge the embedded IPv4.
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) {
    const embedded = `${(g[6]! >> 8) & 0xff}.${g[6]! & 0xff}.${(g[7]! >> 8) & 0xff}.${g[7]! & 0xff}`;
    return isPrivateOrRestrictedIpv4(embedded);
  }
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((a & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (a === 0x0100 && b === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard-only
  if (a === 0x0064 && b === 0xff9b) return true; // NAT64 well-known + local-use translation
  if (a === 0x2001 && b === 0x0000) return true; // Teredo (embeds IPv4)
  if (a === 0x2001 && b === 0x0002) return true; // benchmarking
  if (a === 0x2001 && b === 0x0db8) return true; // documentation
  if (a === 0x2001 && (b & 0xfff0) === 0x0010) return true; // ORCHID
  if (a === 0x2001 && (b & 0xfff0) === 0x0020) return true; // ORCHIDv2
  if (a === 0x2002) {
    // 6to4: embedded IPv4 is groups 1-2.
    const embedded = `${(b >> 8) & 0xff}.${b & 0xff}.${(g[2]! >> 8) & 0xff}.${g[2]! & 0xff}`;
    return isPrivateOrRestrictedIpv4(embedded);
  }
  if (a === 0x5f00) return true; // SRv6 SIDs
  return false;
}

export function isPrivateOrRestrictedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrRestrictedIpv4(ip);
  if (version === 6) return isPrivateOrRestrictedIpv6(ip);
  return true;
}

export function isHostAndPortWhitelisted(
  host: string,
  port: number,
  whitelist: OperatorWhitelistConfig
): boolean {
  if (whitelist.mode === 'open') return true;
  const lowerHost = host.toLowerCase();

  for (const pattern of whitelist.allowedHosts) {
    let patternHost = pattern;
    let patternPort: number | null = null;
    const colonIdx = pattern.lastIndexOf(':');
    if (colonIdx > 0 && !pattern.includes(']')) {
      const maybePort = Number(pattern.slice(colonIdx + 1));
      if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
        patternHost = pattern.slice(0, colonIdx);
        patternPort = maybePort;
      }
    }

    if (patternPort !== null && patternPort !== port) continue;

    if (patternHost.includes('/') && net.isIP(lowerHost) === 4) {
      if (matchesIpv4Cidr(lowerHost, patternHost)) return true;
    } else if (patternHost.startsWith('*.')) {
      const suffix = patternHost.slice(1);
      if (lowerHost.endsWith(suffix) || lowerHost === patternHost.slice(2)) return true;
    } else if (lowerHost === patternHost) {
      return true;
    }
  }
  return false;
}

export function sanitizeHostInput(rawHost: unknown): string | null {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/\\:@?#]/.test(trimmed) && net.isIP(trimmed) !== 6) return null;
  if (net.isIP(trimmed) !== 0) return trimmed;
  if (
    /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  return null;
}

/**
 * Client identity for stream caps. `X-Forwarded-For` is only honoured when
 * the operator declares a trusted reverse proxy (TRUST_PROXY=true); otherwise
 * any client could spoof it and evade per-IP limits.
 */
export function getClientIp(
  forwardedFor: string | string[] | undefined,
  remoteAddress: string | undefined,
  trustProxy: boolean
): string {
  if (trustProxy) {
    const header = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    const first = header?.split(',')[0]?.trim();
    if (first && net.isIP(first) !== 0) return first;
  }
  return remoteAddress || 'unknown';
}
