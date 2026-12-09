import net from 'node:net';

export interface GroundUnitPolicy {
  friendly: boolean;
  enemy: boolean;
}

export type GroundVisibilityMode = 'all' | 'friendly' | 'enemy' | 'none';

export interface OperatorServerEntry {
  id: string;
  name: string;
  kind: 'TACVIEW_ACMI' | 'LOCAL_SIM';
  host?: string;
  port?: number;
  password?: string;
  theaterId: string;
  notes?: string;
  groundUnits: GroundUnitPolicy;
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
  /** Allowed ground-unit sides; the ceiling a viewer may select within. */
  groundUnits: GroundUnitPolicy;
  allowedGroundModes: GroundVisibilityMode[];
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
    groundUnits: { ...server.groundUnits },
    allowedGroundModes: allowedGroundModes(server.groundUnits),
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
 * Client identity for stream caps. Forwarded headers are only honoured when
 * the operator declares a trusted reverse proxy (TRUST_PROXY=true); otherwise
 * any client could spoof them and evade per-IP limits.
 *
 * `X-Forwarded-For` alone is not trustworthy even behind a proxy: some
 * proxies (Cloudflare included) append the real client address to a
 * client-supplied header instead of replacing it, so the first entry can be
 * spoofed. When the proxy overwrites a single-value client-IP header (e.g.
 * Cloudflare's `CF-Connecting-IP`), the operator can name it via
 * CLIENT_IP_HEADER and it takes precedence over `X-Forwarded-For`.
 */
export function getClientIp(
  forwardedFor: string | string[] | undefined,
  remoteAddress: string | undefined,
  trustProxy: boolean,
  clientIpHeader?: string | string[] | undefined
): string {
  if (trustProxy) {
    const single = Array.isArray(clientIpHeader) ? clientIpHeader[0] : clientIpHeader;
    const fromHeader = single?.trim();
    if (fromHeader && net.isIP(fromHeader) !== 0) return fromHeader;
    const header = Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor;
    const first = header?.split(',')[0]?.trim();
    if (first && net.isIP(first) !== 0) return first;
  }
  return remoteAddress || 'unknown';
}

/**
 * Trusted-proxy peer allowlist (`TRUSTED_PROXY_IPS`): comma-separated IPs
 * and CIDRs (IPv4 and IPv6) naming the reverse proxies allowed to supply
 * forwarded client-IP headers.
 *
 * Semantics, chosen to fail closed and avoid ambiguous combinations:
 * - Unset/empty: no allowlist; the legacy `TRUST_PROXY` boolean alone
 *   decides (back-compatible).
 * - Set: the allowlist supersedes the boolean. Forwarded headers are
 *   honoured only when the socket peer address is in the list, whether or
 *   not `TRUST_PROXY` is also set. Setting the list is itself the explicit
 *   declaration of which proxies are trusted, so requiring the boolean as
 *   well would only add a way to configure a list that silently does
 *   nothing.
 * - Invalid entries are ignored and reported via `invalidEntries` so the
 *   caller can warn at startup. If the list is set but contains no valid
 *   entries, nobody is trusted: headers are never honoured, even with
 *   `TRUST_PROXY=true`. A typo must not widen trust to every peer.
 */
export interface TrustedProxyAllowlist {
  /** True when TRUSTED_PROXY_IPS was set to a non-empty value. */
  configured: boolean;
  validEntries: number;
  invalidEntries: string[];
  /** True when `peerAddress` (the socket peer) may supply forwarded headers. */
  isTrusted(peerAddress: string | undefined): boolean;
}

/** Normalise an IPv4-mapped IPv6 address (`::ffff:1.2.3.4`) to IPv4. */
function unmapIpv4(address: string): string {
  const lower = address.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    const rest = address.slice('::ffff:'.length);
    if (net.isIPv4(rest)) return rest;
  }
  return address;
}

export function parseTrustedProxyIps(raw: string | undefined): TrustedProxyAllowlist {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const blockList = new net.BlockList();
  const invalidEntries: string[] = [];
  let validEntries = 0;

  for (const entry of entries) {
    const slash = entry.lastIndexOf('/');
    const addressPart = slash === -1 ? entry : entry.slice(0, slash);
    const prefixPart = slash === -1 ? undefined : entry.slice(slash + 1);
    // Strip an IPv6 zone id (fe80::1%eth0); BlockList does not accept one
    // and the zone is meaningless for a peer allowlist.
    const bare = addressPart.split('%')[0];
    const address = unmapIpv4(bare);
    const family = net.isIP(address);
    let prefix: number | undefined;
    if (prefixPart !== undefined) {
      if (!/^\d+$/.test(prefixPart)) {
        invalidEntries.push(entry);
        continue;
      }
      prefix = Number(prefixPart);
      // A mapped-IPv4 CIDR such as ::ffff:10.0.0.0/104 is the IPv4 /8.
      if (address !== bare && prefix >= 96) prefix -= 96;
    }
    if (family === 0) {
      invalidEntries.push(entry);
      continue;
    }
    try {
      if (prefix === undefined) {
        blockList.addAddress(address, family === 4 ? 'ipv4' : 'ipv6');
      } else {
        blockList.addSubnet(address, prefix, family === 4 ? 'ipv4' : 'ipv6');
      }
      validEntries++;
    } catch {
      // Out-of-range prefix etc.: ignore the entry, never crash startup.
      invalidEntries.push(entry);
    }
  }

  return {
    configured: entries.length > 0,
    validEntries,
    invalidEntries,
    isTrusted(peerAddress: string | undefined): boolean {
      if (!peerAddress) return false;
      const peer = unmapIpv4(peerAddress.split('%')[0]);
      const family = net.isIP(peer);
      if (family === 0) return false;
      return blockList.check(peer, family === 4 ? 'ipv4' : 'ipv6');
    },
  };
}

/**
 * Whether forwarded headers from this socket peer may be honoured. A
 * configured allowlist supersedes the `TRUST_PROXY` boolean (see
 * parseTrustedProxyIps); without one, the boolean decides as before.
 */
export function trustForwardedHeaders(
  peerAddress: string | undefined,
  trustProxy: boolean,
  trustedProxies?: TrustedProxyAllowlist
): boolean {
  if (trustedProxies?.configured) return trustedProxies.isTrusted(peerAddress);
  return trustProxy;
}


/**
 * Server-enforced ground-unit visibility.
 *
 * The operator may restrict which ground units a server's viewers may see
 * (e.g. hide enemy SAM/EWR positions on a PvP feed). The policy is a
 * ceiling: a viewer selects All/Friendly/Enemy/None within it, and the
 * relay filters that viewer's snapshot and live stream server-side, so
 * disallowed entities never reach the browser. Air/sea/weapon entities
 * are unaffected.
 *
 * Fail-safe choices:
 * - Malformed `groundUnits` config denies both sides (fail closed) rather
 *   than silently allowing everything the operator meant to restrict.
 * - An entity whose Type has not arrived yet is withheld from restricted
 *   viewers until classified; position-first deltas must not leak.
 * - Neutral/unknown-coalition ground units follow the stricter side:
 *   visible only when both friendly and enemy ground are allowed.
 */
export function parseGroundUnitPolicy(raw: unknown): { policy: GroundUnitPolicy; valid: boolean } {
  if (raw === undefined) return { policy: { friendly: true, enemy: true }, valid: true };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { policy: { friendly: false, enemy: false }, valid: false };
  }
  const rec = raw as Record<string, unknown>;
  const friendly = rec.friendly === undefined ? true : rec.friendly;
  const enemy = rec.enemy === undefined ? true : rec.enemy;
  if (typeof friendly !== 'boolean' || typeof enemy !== 'boolean') {
    return { policy: { friendly: false, enemy: false }, valid: false };
  }
  return { policy: { friendly, enemy }, valid: true };
}

export function allowedGroundModes(policy: GroundUnitPolicy): GroundVisibilityMode[] {
  const modes: GroundVisibilityMode[] = [];
  if (policy.friendly && policy.enemy) modes.push('all');
  if (policy.friendly) modes.push('friendly');
  if (policy.enemy) modes.push('enemy');
  modes.push('none');
  return modes;
}

export function isGroundVisibilityMode(raw: unknown): raw is GroundVisibilityMode {
  return raw === 'all' || raw === 'friendly' || raw === 'enemy' || raw === 'none';
}

/** Effective sides for a viewer: requested mode intersected with policy. */
export function effectiveGroundPolicy(
  requested: unknown,
  policy: GroundUnitPolicy
): GroundUnitPolicy {
  const mode: GroundVisibilityMode = isGroundVisibilityMode(requested) ? requested : 'all';
  return {
    friendly: policy.friendly && (mode === 'all' || mode === 'friendly'),
    enemy: policy.enemy && (mode === 'all' || mode === 'enemy'),
  };
}

export type GroundClassification =
  | { kind: 'other' }
  | { kind: 'unknown' }
  | { kind: 'ground'; side: 'friendly' | 'enemy' | 'neutral' };

function groundSideFromColor(raw: string | undefined): 'friendly' | 'enemy' | 'neutral' | null {
  if (!raw) return null;
  const up = raw.trim().toUpperCase();
  if (up === 'BLUE' || up === 'CYAN') return 'friendly';
  if (up === 'RED' || up === 'ORANGE') return 'enemy';
  if (['GREEN', 'GREY', 'GRAY', 'NEUTRAL', 'WHITE', 'YELLOW'].includes(up)) return 'neutral';
  return null;
}

function groundSideFromCoalition(raw: string | undefined): 'friendly' | 'enemy' | 'neutral' {
  if (!raw) return 'neutral';
  const up = raw.trim().toUpperCase();
  // Mirror the client: Color is authoritative, Coalition is a fallback and
  // is relative to the recorder on some servers, hence only consulted when
  // Color is absent.
  if (
    up.includes('BLUE') || up.includes('BLUFOR') || up.includes('ALLIES') ||
    up.includes('USA') || up.includes('USAF') || up.includes('USN') || up.includes('CYAN') ||
    ['US', 'UK', 'GBR', 'FRA', 'FR', 'GER', 'CAN', 'AUS'].includes(up)
  ) return 'friendly';
  if (
    up.includes('RED') || up.includes('REDFOR') || up.includes('OPFOR') ||
    up.includes('ENEM') || up.includes('USSR') || up.includes('RUSSIA') ||
    up.includes('IRAN') || up.includes('SYRIA') || up.includes('INSURG') ||
    up.includes('CHINA') || up.includes('PLA') || ['RU', 'RUS', 'PRK'].includes(up)
  ) return 'enemy';
  return 'neutral';
}

/** Classify an entity from its merged ACMI attributes. */
export function classifyGroundEntity(attrs: ReadonlyMap<string, string>): GroundClassification {
  const rawType = attrs.get('Type');
  if (!rawType) return { kind: 'unknown' };
  const tokens = new Set(
    rawType.toUpperCase().split('+').map((s) => s.trim()).filter(Boolean)
  );
  if (!tokens.has('GROUND')) return { kind: 'other' };
  const side =
    groundSideFromColor(attrs.get('Color')) ?? groundSideFromCoalition(attrs.get('Coalition'));
  return { kind: 'ground', side };
}

export function groundClassificationAllowed(
  classification: GroundClassification,
  effective: GroundUnitPolicy
): boolean {
  if (classification.kind === 'other') return true;
  if (classification.kind === 'unknown') return false; // withheld until classified
  if (classification.side === 'friendly') return effective.friendly;
  if (classification.side === 'enemy') return effective.enemy;
  return effective.friendly && effective.enemy; // neutral follows stricter side
}

/**
 * Merged ACMI state snapshot for shared-upstream fan-out.
 *
 * ACMI is stateful: object definitions, reference coordinates and the frame
 * clock arrive once at connect time, then only deltas follow. A viewer who
 * joins a shared upstream mid-stream therefore needs the current merged
 * state replayed before live chunks, or their picture is broken. This class
 * tracks the latest value of every attribute per object (with component-wise
 * merging for partial `T=` position records) and renders it as a synthetic
 * initial ACMI chunk.
 *
 * Bounds protect the server from a hostile/broken upstream: line length,
 * entity count, attributes per entity and total snapshot size are capped;
 * exceeding them throws and the caller tears the upstream down.
 */
export const MAX_SNAPSHOT_ENTITIES = 10000;
export const MAX_SNAPSHOT_ATTRIBUTES_PER_ENTITY = 128;
export const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
export const MAX_UPSTREAM_LINE_CHARS = 1000000;

function splitSnapshotFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

function escapeSnapshotValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/,/g, '\\,');
}

function hasTrailingUnescapedBackslash(line: string): boolean {
  let count = 0;
  for (let i = line.length - 1; i >= 0 && line[i] === '\\'; i--) count++;
  return count % 2 === 1;
}

export class AcmiSnapshot {
  private lineBuffer = '';
  private continuationBuffer = '';
  private fileVersion = '2.2';
  private currentTimeSec: number | null = null;
  private readonly globalProps = new Map<string, string>();
  private readonly entities = new Map<string, Map<string, string>>();
  private approxBytes = 0;

  get entityCount(): number {
    return this.entities.size;
  }

  /** Approximate merged-state size in characters (keys + values + ids). */
  get approxSnapshotBytes(): number {
    return this.approxBytes;
  }

  /** Feed raw upstream text. Throws on oversized lines / snapshot overflow. */
  feed(text: string): void {
    this.lineBuffer += text.replace(/\0/g, '');
    const rawLines = this.lineBuffer.split(/\r?\n/);
    this.lineBuffer = rawLines.pop() ?? '';
    if (this.lineBuffer.length > MAX_UPSTREAM_LINE_CHARS) {
      this.lineBuffer = '';
      throw new Error('Upstream ACMI line exceeds size limit.');
    }
    for (const rawLine of rawLines) {
      if (rawLine.length > MAX_UPSTREAM_LINE_CHARS) {
        throw new Error('Upstream ACMI line exceeds size limit.');
      }
      const merged = this.continuationBuffer ? `${this.continuationBuffer} ${rawLine}` : rawLine;
      if (merged.length > MAX_UPSTREAM_LINE_CHARS) {
        this.continuationBuffer = '';
        throw new Error('Upstream ACMI line exceeds size limit.');
      }
      if (hasTrailingUnescapedBackslash(merged)) {
        this.continuationBuffer = merged.slice(0, -1);
        continue;
      }
      this.continuationBuffer = '';
      this.applyLine(merged.trim());
    }
  }

  private applyLine(line: string): void {
    if (!line) return;
    if (line.startsWith('XtraLib.') || line.startsWith('Tacview.')) return;
    if (line.startsWith('FileType=')) return;
    if (line.startsWith('FileVersion=')) {
      this.fileVersion = line.slice('FileVersion='.length).trim() || this.fileVersion;
      return;
    }
    if (line.startsWith('#')) {
      const parsed = parseFloat(line.slice(1));
      if (Number.isFinite(parsed)) this.currentTimeSec = parsed;
      return;
    }

    const parts = splitSnapshotFields(line);
    const objId = (parts[0] ?? '').trim();
    if (!objId) return;

    if (objId.startsWith('-')) {
      const dead = this.entities.get(objId.slice(1));
      if (dead) {
        for (const [key, value] of dead) this.approxBytes -= key.length + value.length;
        this.entities.delete(objId.slice(1));
      }
      return;
    }

    const isGlobal = objId === '0';
    if (!isGlobal && !/^[0-9a-fA-F]+$/.test(objId)) return;

    let attrs: Map<string, string>;
    if (isGlobal) {
      attrs = this.globalProps;
    } else {
      const existing = this.entities.get(objId);
      if (existing) {
        attrs = existing;
      } else {
        if (this.entities.size >= MAX_SNAPSHOT_ENTITIES) {
          throw new Error('Upstream ACMI entity count exceeds snapshot limit.');
        }
        attrs = new Map<string, string>();
        this.entities.set(objId, attrs);
        this.approxBytes += objId.length;
      }
    }

    for (let i = 1; i < parts.length; i++) {
      const field = parts[i]!;
      const eq = field.indexOf('=');
      if (eq === -1) continue;
      const key = field.slice(0, eq).trim();
      if (!key) continue;
      // Events are transient, not state; replaying them to late joiners
      // would fabricate history.
      if (key === 'Event') continue;
      let value = field.slice(eq + 1);

      if (key === 'T' && attrs.has('T')) {
        // Partial position records leave unchanged components empty; merge
        // component-wise so the snapshot keeps the full last-known position.
        const prev = attrs.get('T')!.split('|');
        const next = value.split('|');
        const mergedParts: string[] = [];
        for (let c = 0; c < Math.max(prev.length, next.length); c++) {
          mergedParts.push(next[c] !== undefined && next[c] !== '' ? next[c]! : prev[c] ?? '');
        }
        value = mergedParts.join('|');
      }

      const previous = attrs.get(key);
      if (previous === undefined) {
        if (!isGlobal && attrs.size >= MAX_SNAPSHOT_ATTRIBUTES_PER_ENTITY) {
          throw new Error('Upstream ACMI attribute count exceeds snapshot limit.');
        }
        this.approxBytes += key.length + value.length;
      } else {
        this.approxBytes += value.length - previous.length;
      }
      if (this.approxBytes > MAX_SNAPSHOT_BYTES) {
        throw new Error('Upstream ACMI snapshot exceeds size limit.');
      }
      attrs.set(key, value);
    }
  }

  /** Merged attributes for one entity (copy), or undefined. */
  entityAttrs(id: string): Map<string, string> | undefined {
    const attrs = this.entities.get(id);
    return attrs ? new Map(attrs) : undefined;
  }

  /** Render one entity's merged state as a single ACMI line, or null. */
  renderEntity(id: string): string | null {
    const attrs = this.entities.get(id);
    if (!attrs || attrs.size === 0) return null;
    const fields = [...attrs.entries()].map(
      ([key, value]) => `${key}=${escapeSnapshotValue(value)}`
    );
    return `${id},${fields.join(',')}`;
  }

  /**
   * Render merged state filtered by ground-visibility policy. Returns the
   * chunk plus the ids actually sent, so the caller's live filter can seed
   * its sent-set (removals/reclassifications of unseen entities must be
   * suppressed, not leaked).
   */
  renderFiltered(effective: GroundUnitPolicy): { text: string; sentIds: Set<string> } {
    const lines: string[] = ['FileType=text/acmi/tacview', `FileVersion=${this.fileVersion}`];
    if (this.globalProps.size > 0) {
      const fields = [...this.globalProps.entries()].map(
        ([key, value]) => `${key}=${escapeSnapshotValue(value)}`
      );
      lines.push(`0,${fields.join(',')}`);
    }
    if (this.currentTimeSec !== null) lines.push(`#${this.currentTimeSec}`);
    const sentIds = new Set<string>();
    for (const [id, attrs] of this.entities) {
      if (attrs.size === 0) continue;
      if (!groundClassificationAllowed(classifyGroundEntity(attrs), effective)) continue;
      const line = this.renderEntity(id);
      if (line) {
        lines.push(line);
        sentIds.add(id);
      }
    }
    return { text: `${lines.join('\n')}\n`, sentIds };
  }

  /** Render merged state as an initial ACMI chunk for a late joiner. */
  render(): string {
    const lines: string[] = [
      'FileType=text/acmi/tacview',
      `FileVersion=${this.fileVersion}`,
    ];
    if (this.globalProps.size > 0) {
      const fields = [...this.globalProps.entries()].map(
        ([key, value]) => `${key}=${escapeSnapshotValue(value)}`
      );
      lines.push(`0,${fields.join(',')}`);
    }
    if (this.currentTimeSec !== null) lines.push(`#${this.currentTimeSec}`);
    for (const [id, attrs] of this.entities) {
      if (attrs.size === 0) continue;
      const fields = [...attrs.entries()].map(
        ([key, value]) => `${key}=${escapeSnapshotValue(value)}`
      );
      lines.push(`${id},${fields.join(',')}`);
    }
    return `${lines.join('\n')}\n`;
  }
}

/**
 * Stateful per-subscriber live-chunk filter for restricted viewers.
 *
 * The shared upstream chunk is parsed line by line (buffering partial
 * lines and ACMI continuations across TCP chunks). Each entity's
 * classification attributes (Type/Color/Coalition) are tracked so late
 * arrival or mid-stream reclassification is handled: an entity that
 * becomes disallowed after being sent gets a removal line; one that
 * becomes allowed is sent as full merged state from the snapshot.
 * Removals of entities the viewer never saw are suppressed. Event=
 * fields are stripped (transient, and they reference entity ids).
 */
export class GroundVisibilityFilter {
  private readonly effective: GroundUnitPolicy;
  private lineBuffer = '';
  private continuationBuffer = '';
  private readonly sent = new Set<string>();
  private readonly classAttrs = new Map<string, Map<string, string>>();

  constructor(effective: GroundUnitPolicy) {
    this.effective = effective;
  }

  /** Seed from the hub snapshot; returns the filtered snapshot chunk. */
  seedFromSnapshot(snapshot: AcmiSnapshot): string {
    const { text, sentIds } = snapshot.renderFiltered(this.effective);
    for (const id of sentIds) this.sent.add(id);
    return text;
  }

  /** Filter one live upstream chunk. Snapshot must already include it. */
  filterChunk(text: string, snapshot: AcmiSnapshot): string {
    this.lineBuffer += text.replace(/\0/g, '');
    const rawLines = this.lineBuffer.split(/\r?\n/);
    this.lineBuffer = rawLines.pop() ?? '';
    if (this.lineBuffer.length > MAX_UPSTREAM_LINE_CHARS) this.lineBuffer = '';
    const out: string[] = [];
    for (const rawLine of rawLines) {
      const merged = this.continuationBuffer ? `${this.continuationBuffer} ${rawLine}` : rawLine;
      if (hasTrailingUnescapedBackslash(merged)) {
        this.continuationBuffer = merged.slice(0, -1);
        continue;
      }
      this.continuationBuffer = '';
      const emitted = this.filterLine(merged.trim(), snapshot);
      if (emitted) out.push(emitted);
    }
    return out.length > 0 ? `${out.join('\n')}\n` : '';
  }

  private filterLine(line: string, snapshot: AcmiSnapshot): string | null {
    if (!line) return null;
    if (
      line.startsWith('#') ||
      line.startsWith('FileType=') ||
      line.startsWith('FileVersion=') ||
      line.startsWith('XtraLib.') ||
      line.startsWith('Tacview.')
    ) {
      return line;
    }
    const parts = splitSnapshotFields(line);
    const objId = (parts[0] ?? '').trim();
    if (!objId) return null;

    if (objId.startsWith('-')) {
      const id = objId.slice(1);
      this.classAttrs.delete(id);
      if (this.sent.delete(id)) return line;
      return null; // never saw it: removal would leak existence
    }

    if (objId === '0') {
      // Global line: strip transient Event fields (they reference ids).
      const fields = parts.slice(1).filter((f) => !f.startsWith('Event='));
      return fields.length > 0 ? `0,${fields.join(',')}` : null;
    }
    if (!/^[0-9a-fA-F]+$/.test(objId)) return null; // unknown format: suppress

    // Track classification attributes across deltas.
    let attrs = this.classAttrs.get(objId);
    if (!attrs) {
      if (this.classAttrs.size >= MAX_SNAPSHOT_ENTITIES) return null;
      attrs = new Map<string, string>();
      this.classAttrs.set(objId, attrs);
    }
    for (let i = 1; i < parts.length; i++) {
      const field = parts[i]!;
      const eq = field.indexOf('=');
      if (eq === -1) continue;
      const key = field.slice(0, eq).trim();
      if (key === 'Type' || key === 'Color' || key === 'Coalition') {
        attrs.set(key, field.slice(eq + 1));
      }
    }

    const allowed = groundClassificationAllowed(
      classifyGroundEntity(attrs),
      this.effective
    );
    if (!allowed) {
      if (this.sent.delete(objId)) return `-${objId}`;
      return null;
    }
    const cleanFields = parts.slice(1).filter((f) => !f.startsWith('Event='));
    if (this.sent.has(objId)) {
      return cleanFields.length > 0 ? `${objId},${cleanFields.join(',')}` : null;
    }
    // Newly visible (first sighting or reclassification): send full merged
    // state so the client gets position + identity atomically.
    this.sent.add(objId);
    return snapshot.renderEntity(objId) ?? `${objId},${cleanFields.join(',')}`;
  }
}
