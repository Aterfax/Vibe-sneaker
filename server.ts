import 'dotenv/config';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import {
  AcmiSnapshot,
  AttemptRateLimiter,
  GroundVisibilityFilter,
  effectiveGroundPolicy,
  parseGroundUnitPolicy,
  getClientIp,
  isHostAndPortWhitelisted,
  isPrivateOrRestrictedIp,
  parseBooleanEnv,
  parseBoundedInt,
  parseTrustedProxyIps,
  trustForwardedHeaders,
  sanitizeHostInput,
  toPublicRelayPolicy,
  toPublicServerList,
  type GroundUnitPolicy,
  type OperatorServerEntry,
  type OperatorWhitelistConfig,
} from './server-utils.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = parseBoundedInt(process.env.PORT, 3000, 1, 65535);
const HOST = process.env.HOST?.trim() || '0.0.0.0';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
// Only honour X-Forwarded-For when the operator runs a trusted reverse proxy
// in front of this process; otherwise it is client-spoofable.
const TRUST_PROXY = parseBooleanEnv(process.env.TRUST_PROXY, false);
// Optional allowlist of reverse-proxy peer IPs/CIDRs allowed to supply
// forwarded client-IP headers. When set it supersedes TRUST_PROXY:
// headers are honoured only from listed peers (fail closed on typos).
const TRUSTED_PROXIES = parseTrustedProxyIps(process.env.TRUSTED_PROXY_IPS);
if (TRUSTED_PROXIES.invalidEntries.length > 0) {
  console.warn(
    `Ignoring invalid TRUSTED_PROXY_IPS entries: ${TRUSTED_PROXIES.invalidEntries.join(', ')}`
  );
}
if (TRUSTED_PROXIES.configured && TRUSTED_PROXIES.validEntries === 0) {
  console.warn(
    'TRUSTED_PROXY_IPS is set but has no valid entries; forwarded client-IP headers will never be honoured.'
  );
}
// Optional single-value client-IP header the trusted proxy overwrites (e.g.
// cf-connecting-ip behind Cloudflare, which appends to X-Forwarded-For
// instead of replacing it, leaving the first XFF entry spoofable).
const CLIENT_IP_HEADER = (() => {
  const raw = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  return raw && /^[a-z0-9-]+$/.test(raw) ? raw : undefined;
})();
const MAX_STREAMS_PER_IP = parseBoundedInt(process.env.MAX_STREAMS_PER_IP, 10, 1, 1000);
const MAX_STREAMS_TOTAL = parseBoundedInt(process.env.MAX_STREAMS_TOTAL, 50, 1, 10000);
const STREAM_ATTEMPTS_PER_MINUTE = parseBoundedInt(
  process.env.STREAM_ATTEMPTS_PER_MINUTE,
  30,
  1,
  100000
);
// Static asset / SPA fallback requests per minute per client IP (production
// only). Generous: a page load fetches a handful of chunks, so this allows
// many loads per minute behind a shared NAT/proxy while bounding filesystem
// abuse (CodeQL js/missing-rate-limiting).
const STATIC_REQUESTS_PER_MINUTE = parseBoundedInt(
  process.env.STATIC_REQUESTS_PER_MINUTE,
  600,
  1,
  100000
);
const DEFAULT_ALLOWED_HOSTS = ['*.hoggitworld.com', 'atwar.online', '*.victorromeosierra.com'];
const DEFAULT_ALLOWED_PORTS = [42674, 42675, 42676, 42677, 42678, 42679, 42680];
const CONNECT_TIMEOUT_MS = 7000;
const HANDSHAKE_VERIFY_TIMEOUT_MS = 6000;
const MAX_BANNER_BYTES = 8192;
// Shared upstream fan-out: one Tacview socket per configured server, shared
// by every viewer. After the last viewer leaves, the upstream is held for a
// short grace period so refreshes/reconnects reuse it instead of churning
// the upstream server.
const UPSTREAM_IDLE_GRACE_MS = parseBoundedInt(process.env.UPSTREAM_IDLE_GRACE_MS, 10000, 0, 300000);
// A viewer who cannot keep up is disconnected rather than buffering without
// bound or pausing the shared upstream for everyone else.
const MAX_SUBSCRIBER_BUFFER_BYTES = parseBoundedInt(
  process.env.MAX_SUBSCRIBER_BUFFER_BYTES,
  4 * 1024 * 1024,
  16384,
  64 * 1024 * 1024
);
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, 'config', 'servers.json');

interface OperatorConfig {
  whitelist: OperatorWhitelistConfig;
  servers: OperatorServerEntry[];
  configSource: string;
}

interface ActiveStreamEntry {
  cleanup: () => void;
}

const activeStreamsByIp = new Map<string, number>();
const activeStreamByClientId = new Map<string, ActiveStreamEntry>();
const activeStreamEntries = new Set<ActiveStreamEntry>();
const streamAttemptLimiter = new AttemptRateLimiter(STREAM_ATTEMPTS_PER_MINUTE, 60_000);

/**
 * Rate limiter for production static-file serving and the SPA fallback.
 * Keyed with the same client-IP logic as the stream caps: forwarded headers
 * are only honoured from trusted proxy peers (TRUSTED_PROXY_IPS allowlist
 * when configured, else TRUST_PROXY; CLIENT_IP_HEADER taking
 * precedence), so the key is not spoofable via X-Forwarded-For when no
 * trusted proxy is declared. express-rate-limit's own proxy validations are
 * disabled because that handling is done here, deliberately, instead of via
 * Express's `trust proxy` setting.
 */
/**
 * Client IP for per-IP limits, from forwarded headers only when the socket
 * peer is a trusted proxy (TRUSTED_PROXY_IPS allowlist if configured, else
 * the TRUST_PROXY boolean).
 */
function resolveClientIp(req: Request): string {
  return getClientIp(
    req.headers['x-forwarded-for'],
    req.socket.remoteAddress,
    trustForwardedHeaders(req.socket.remoteAddress, TRUST_PROXY, TRUSTED_PROXIES),
    CLIENT_IP_HEADER ? req.headers[CLIENT_IP_HEADER] : undefined
  );
}

function createStaticRateLimiter() {
  return rateLimit({
    windowMs: 60_000,
    limit: STATIC_REQUESTS_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: 'Too many requests, please try again later.',
    keyGenerator: (req: Request) => ipKeyGenerator(resolveClientIp(req)),
    validate: { trustProxy: false, xForwardedForHeader: false },
  });
}
let activeStreamsTotal = 0;

function resolveConfigFilePath(): string {
  const custom = process.env.TACVIEW_CONFIG_PATH?.trim();
  if (!custom) return DEFAULT_CONFIG_PATH;
  const resolved = path.resolve(__dirname, custom);
  if (!resolved.startsWith(__dirname + path.sep) && resolved !== DEFAULT_CONFIG_PATH) {
    return DEFAULT_CONFIG_PATH;
  }
  return resolved;
}

function loadOperatorConfig(): OperatorConfig {
  const configPath = resolveConfigFilePath();
  let parsed: {
    whitelist?: {
      mode?: unknown;
      allowedHosts?: unknown;
      allowedPorts?: unknown;
      allowPrivate?: unknown;
    };
    servers?: unknown[];
  } = {};

  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    parsed = JSON.parse(raw);
  } catch (err) {
    console.warn(
      `Unable to read operator config at ${configPath}:`,
      err instanceof Error ? err.message : err
    );
  }

  // Whitelist originates from filesystem config, with optional operator env overrides
  const fileWl = parsed.whitelist ?? {};
  const envMode = process.env.TACVIEW_WHITELIST_MODE?.trim().toLowerCase();
  const mode: 'strict' | 'open' =
    envMode === 'open'
      ? 'open'
      : envMode === 'strict'
        ? 'strict'
        : fileWl.mode === 'open'
          ? 'open'
          : 'strict';

  const envAllowlist = process.env.TACVIEW_ALLOWLIST?.trim();
  let allowedHosts: string[] = DEFAULT_ALLOWED_HOSTS;
  if (envAllowlist) {
    const list = envAllowlist
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (list.length > 0) allowedHosts = list;
  } else if (Array.isArray(fileWl.allowedHosts)) {
    const list = fileWl.allowedHosts
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (list.length > 0) allowedHosts = list;
  }

  const envPorts = process.env.TACVIEW_ALLOWED_PORTS?.trim();
  let allowedPorts: number[] = DEFAULT_ALLOWED_PORTS;
  if (envPorts) {
    const list = envPorts
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    if (list.length > 0) allowedPorts = list;
  } else if (Array.isArray(fileWl.allowedPorts)) {
    const list = fileWl.allowedPorts
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0 && n <= 65535);
    if (list.length > 0) allowedPorts = list;
  }

  const allowPrivate =
    process.env.TACVIEW_ALLOW_PRIVATE !== undefined
      ? process.env.TACVIEW_ALLOW_PRIVATE === 'true'
      : fileWl.allowPrivate === true;

  const servers: OperatorServerEntry[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(parsed.servers)) {
    for (const item of parsed.servers) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const kind =
        rec.kind === 'LOCAL_SIM' ? 'LOCAL_SIM' : rec.kind === 'TACVIEW_ACMI' ? 'TACVIEW_ACMI' : null;
      const theaterId = typeof rec.theaterId === 'string' ? rec.theaterId.trim() : 'caucasus';
      if (!id || !name || !kind) continue;
      if (seenIds.has(id)) {
        console.warn(`Ignoring duplicate server id "${id}" in operator config.`);
        continue;
      }
      seenIds.add(id);

      const { policy: groundUnits, valid: groundUnitsValid } = parseGroundUnitPolicy(
        rec.groundUnits
      );
      if (!groundUnitsValid) {
        console.warn(
          `Server "${id}" has malformed groundUnits config; denying all ground units for it (fail closed).`
        );
      }
      if (kind === 'LOCAL_SIM') {
        servers.push({
          id,
          name,
          kind,
          theaterId,
          notes: typeof rec.notes === 'string' ? rec.notes : undefined,
          groundUnits,
        });
      } else {
        const host = sanitizeHostInput(rec.host);
        const port = Number(rec.port ?? 42674);
        if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
        servers.push({
          id,
          name,
          kind,
          host,
          port,
          password: typeof rec.password === 'string' ? rec.password : undefined,
          theaterId,
          notes: typeof rec.notes === 'string' ? rec.notes : undefined,
          groundUnits,
        });
      }
    }
  }

  return {
    whitelist: { mode, allowedHosts, allowedPorts, allowPrivate },
    servers,
    configSource: path.relative(__dirname, configPath) || 'config/servers.json',
  };
}

// Cache the parsed config keyed by file identity so request handling does not
// synchronously re-read and re-parse it on every API call. Operator edits are
// picked up when the file's mtime/size changes.
let configCache: { key: string; config: OperatorConfig } | null = null;

function getOperatorConfig(): OperatorConfig {
  const configPath = resolveConfigFilePath();
  let stamp = 'unreadable';
  try {
    const stat = fs.statSync(configPath);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    // Fall through: loadOperatorConfig logs and returns defaults.
  }
  const envKey = [
    process.env.TACVIEW_WHITELIST_MODE ?? '',
    process.env.TACVIEW_ALLOWLIST ?? '',
    process.env.TACVIEW_ALLOWED_PORTS ?? '',
    process.env.TACVIEW_ALLOW_PRIVATE ?? '',
  ].join('|');
  const key = `${configPath}|${stamp}|${envKey}`;
  if (configCache?.key === key) return configCache.config;
  const config = loadOperatorConfig();
  configCache = { key, config };
  return config;
}

function looksLikeTacviewBanner(text: string): boolean {
  return (
    text.includes('XtraLib.Stream.') ||
    text.includes('Tacview.RealTimeTelemetry.') ||
    text.includes('FileType=text/acmi/tacview') ||
    text.includes('FileVersion=')
  );
}

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (IS_PRODUCTION) {
    // Basemap tiles come from Esri; fonts from Google Fonts. Everything else
    // is same-origin. Dev mode omits CSP so Vite HMR keeps working.
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https://server.arcgisonline.com https://s3.amazonaws.com",
        "connect-src 'self' https://server.arcgisonline.com https://s3.amazonaws.com https://demotiles.maplibre.org",
        "worker-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
      ].join('; ')
    );
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '8kb' }));
  // Body-parser failures (malformed/oversized JSON) get the same JSON
  // error shape as the API, not Express's default HTML error page with
  // a stack trace in the server log.
  const jsonErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
    const status =
      typeof err === 'object' && err !== null && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(status).json({
      error: status === 413 ? 'Request body too large.' : 'Malformed JSON request body.',
    });
  };
  app.use(jsonErrorHandler);


  // ---------------------------------------------------------------------------
  // Shared upstream fan-out.
  //
  // Exactly one upstream Tacview socket exists per configured server, however
  // many browsers are watching. Viewers subscribe to the hub; late joiners
  // first receive a merged ACMI state snapshot (see AcmiSnapshot), then live
  // chunks. The upstream closes when the last viewer leaves (after a short
  // grace period), and any upstream failure ends every subscription so the
  // next viewer triggers a fresh connection.
  // ---------------------------------------------------------------------------
  interface Subscriber {
    res: Response;
    /** Null when unrestricted (both sides allowed): exact legacy path. */
    groundFilter: GroundVisibilityFilter | null;
    clientIp: string;
    clientKey: string;
    hub: UpstreamHub;
    headersSent: boolean;
    cleanedUp: boolean;
    keepaliveTimer: ReturnType<typeof setInterval> | null;
    entry: ActiveStreamEntry;
    cleanup: () => void;
    writeRaw: (payload: string) => void;
    sendHeaders: () => void;
    fail: (status: number, publicError: string) => void;
  }

  interface UpstreamHub {
    serverId: string;
    groundUnits: GroundUnitPolicy;
    name: string;
    host: string;
    port: number;
    password: string;
    subscribers: Set<Subscriber>;
    socket: net.Socket | null;
    decoder: StringDecoder;
    snapshot: AcmiSnapshot;
    verified: boolean;
    initialBuffer: string;
    closed: boolean;
    connectTimer: ReturnType<typeof setTimeout> | null;
    handshakeTimer: ReturnType<typeof setTimeout> | null;
    idleTimer: ReturnType<typeof setTimeout> | null;
    startedAt: number;
    peakSubscribers: number;
    upstreamBytes: number;
  }

  const upstreamHubs = new Map<string, UpstreamHub>();

  const closeHub = (
    hub: UpstreamHub,
    failure?: { status: number; publicError: string; logDetail?: string }
  ): void => {
    if (hub.closed) return;
    hub.closed = true;
    if (hub.connectTimer) clearTimeout(hub.connectTimer);
    if (hub.handshakeTimer) clearTimeout(hub.handshakeTimer);
    if (hub.idleTimer) clearTimeout(hub.idleTimer);
    if (upstreamHubs.get(hub.serverId) === hub) upstreamHubs.delete(hub.serverId);
    // Operational telemetry so snapshot/buffer limits can be checked
    // against real feeds rather than guessed.
    console.log(
      `Tacview relay: upstream "${hub.name}" closed after ${Math.round((Date.now() - hub.startedAt) / 1000)}s, ` +
        `peak viewers ${hub.peakSubscribers}, entities ${hub.snapshot.entityCount}, ` +
        `snapshot ~${Math.round(hub.snapshot.approxSnapshotBytes / 1024)} KiB, ` +
        `upstream ${Math.round(hub.upstreamBytes / 1024)} KiB total.`
    );
    hub.socket?.destroy();
    hub.socket = null;
    if (failure?.logDetail) console.warn(`Tacview relay: ${failure.logDetail}`);
    for (const sub of [...hub.subscribers]) {
      if (failure) sub.fail(failure.status, failure.publicError);
      else sub.cleanup();
    }
  };

  const scheduleIdleClose = (hub: UpstreamHub): void => {
    if (hub.closed || hub.subscribers.size > 0) return;
    if (UPSTREAM_IDLE_GRACE_MS === 0) {
      closeHub(hub);
      return;
    }
    if (hub.idleTimer) clearTimeout(hub.idleTimer);
    hub.idleTimer = setTimeout(() => closeHub(hub), UPSTREAM_IDLE_GRACE_MS);
    hub.idleTimer.unref?.();
  };

  const broadcastChunk = (hub: UpstreamHub, chunkText: string): void => {
    if (!chunkText) return;
    let sharedPayload: string | null = null;
    for (const sub of [...hub.subscribers]) {
      if (!sub.headersSent) continue;
      if (!sub.groundFilter) {
        sharedPayload ??= `event: acmi\ndata: ${JSON.stringify({ chunk: chunkText })}\n\n`;
        sub.writeRaw(sharedPayload);
      } else {
        const filtered = sub.groundFilter.filterChunk(chunkText, hub.snapshot);
        if (filtered) {
          sub.writeRaw(`event: acmi\ndata: ${JSON.stringify({ chunk: filtered })}\n\n`);
        }
      }
    }
  };

  const snapshotChunkFor = (hub: UpstreamHub, sub: Subscriber): string =>
    sub.groundFilter ? sub.groundFilter.seedFromSnapshot(hub.snapshot) : hub.snapshot.render();

  const startUpstream = (hub: UpstreamHub, resolvedIp: string, resolvedFamily: number): void => {
    const socket = net.createConnection({ host: resolvedIp, port: hub.port, family: resolvedFamily });
    hub.socket = socket;

    hub.connectTimer = setTimeout(() => {
      if (!hub.verified) {
        closeHub(hub, {
          status: 504,
          publicError: `Timed out connecting to "${hub.name}".`,
          logDetail: `connect timeout to ${hub.host}:${hub.port}`,
        });
      }
    }, CONNECT_TIMEOUT_MS);

    socket.on('connect', () => {
      if (hub.closed) {
        socket.destroy();
        return;
      }
      if (hub.connectTimer) clearTimeout(hub.connectTimer);
      const handshake = `XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nLinesman-GCI\n${hub.password}\0`;
      socket.write(handshake);
      hub.handshakeTimer = setTimeout(() => {
        if (!hub.verified) {
          closeHub(hub, {
            status: 502,
            publicError: `"${hub.name}" did not return a valid Tacview ACMI telemetry stream.`,
            logDetail: `${hub.host}:${hub.port} sent no recognisable Tacview banner`,
          });
        }
      }, HANDSHAKE_VERIFY_TIMEOUT_MS);
    });

    socket.on('data', (chunk: Buffer) => {
      if (hub.closed) return;
      hub.upstreamBytes += chunk.length;
      // StringDecoder holds partial multi-byte sequences across TCP chunks.
      const text = hub.decoder.write(chunk);
      if (!hub.verified) {
        hub.initialBuffer += text;
        if (looksLikeTacviewBanner(hub.initialBuffer)) {
          hub.verified = true;
          if (hub.handshakeTimer) clearTimeout(hub.handshakeTimer);
          try {
            hub.snapshot.feed(hub.initialBuffer);
          } catch (err) {
            closeHub(hub, {
              status: 502,
              publicError: `"${hub.name}" sent an invalid telemetry stream.`,
              logDetail: `snapshot rejected initial data from ${hub.host}:${hub.port}: ${err instanceof Error ? err.message : 'unknown error'}`,
            });
            return;
          }
          hub.initialBuffer = '';
          // Every waiting viewer starts from the merged snapshot (filtered
          // per viewer when ground visibility is restricted); live chunks
          // follow from the next upstream data event.
          for (const sub of [...hub.subscribers]) {
            if (!sub.headersSent) {
              sub.sendHeaders();
              sub.writeRaw(
                `event: acmi\ndata: ${JSON.stringify({ chunk: snapshotChunkFor(hub, sub) })}\n\n`
              );
            }
          }
        } else if (hub.initialBuffer.length > MAX_BANNER_BYTES) {
          closeHub(hub, {
            status: 502,
            publicError: `"${hub.name}" returned an unrecognized protocol banner (expected Tacview ACMI).`,
            logDetail: `${hub.host}:${hub.port} banner exceeded ${MAX_BANNER_BYTES} bytes without matching`,
          });
        }
        return;
      }

      try {
        hub.snapshot.feed(text);
      } catch (err) {
        closeHub(hub, {
          status: 502,
          publicError: `"${hub.name}" sent an invalid telemetry stream.`,
          logDetail: `snapshot rejected data from ${hub.host}:${hub.port}: ${err instanceof Error ? err.message : 'unknown error'}`,
        });
        return;
      }
      broadcastChunk(hub, text);
    });

    socket.on('error', (err) => {
      if (hub.closed) return;
      closeHub(hub, {
        status: 502,
        publicError: hub.verified
          ? 'Upstream telemetry connection failed.'
          : `Connection to "${hub.name}" failed.`,
        logDetail: `socket error for ${hub.host}:${hub.port}: ${err.message}`,
      });
    });

    socket.on('close', () => {
      if (hub.closed) return;
      closeHub(hub, {
        status: 502,
        publicError: hub.verified
          ? 'Upstream telemetry connection closed.'
          : `"${hub.name}" closed the connection before streaming.`,
        logDetail: `${hub.host}:${hub.port} closed ${hub.verified ? 'mid-stream' : 'before banner verification'}`,
      });
    });
  };

  // Resolve and validate the endpoint, then open the single upstream socket.
  // Only the viewer who creates the hub triggers this; everyone else joins.
  const resolveAndStartUpstream = async (
    hub: UpstreamHub,
    allowPrivate: boolean
  ): Promise<void> => {
    let resolvedIp: string;
    let resolvedFamily: number;
    try {
      if (net.isIP(hub.host) !== 0) {
        if (!allowPrivate && isPrivateOrRestrictedIp(hub.host)) {
          closeHub(hub, {
            status: 403,
            publicError: 'Connections to private, loopback, or link-local addresses are blocked.',
          });
          return;
        }
        resolvedIp = hub.host;
        resolvedFamily = net.isIP(hub.host);
      } else {
        const records = await dns.lookup(hub.host, { all: true });
        if (records.length === 0) {
          closeHub(hub, {
            status: 502,
            publicError: `Could not resolve "${hub.name}".`,
            logDetail: `DNS returned no addresses for ${hub.host}`,
          });
          return;
        }
        if (!allowPrivate) {
          for (const rec of records) {
            if (isPrivateOrRestrictedIp(rec.address)) {
              closeHub(hub, {
                status: 403,
                publicError: `Server "${hub.name}" resolved to a restricted internal/private address.`,
                logDetail: `${hub.host} resolved to restricted address ${rec.address}`,
              });
              return;
            }
          }
        }
        // Connect to the validated address, not the hostname, so a second
        // DNS answer cannot rebind the connection to a private target.
        resolvedIp = records[0]!.address;
        resolvedFamily = records[0]!.family;
      }
    } catch (err) {
      closeHub(hub, {
        status: 502,
        publicError: `Could not resolve "${hub.name}".`,
        logDetail: `DNS lookup for ${hub.host} failed: ${err instanceof Error ? err.message : 'unknown error'}`,
      });
      return;
    }
    // All viewers may have left (and the grace period expired) during DNS.
    if (hub.closed) return;
    startUpstream(hub, resolvedIp, resolvedFamily);
  };

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/tacview/policy', (_req: Request, res: Response) => {
    res.json(toPublicRelayPolicy(getOperatorConfig().whitelist));
  });

  // Read-only preselected server roster. Endpoints and whitelist patterns are
  // operator detail and are deliberately not published to browsers.
  app.get('/api/tacview/servers', (_req: Request, res: Response) => {
    const cfg = getOperatorConfig();
    res.json({
      servers: toPublicServerList(cfg.servers),
      policy: toPublicRelayPolicy(cfg.whitelist),
    });
  });

  // Strict serverId-only stream relay: clients cannot pass arbitrary hosts,
  // ports, or credentials. Viewers of the same server share one upstream
  // Tacview socket via fan-out (see UpstreamHub above).
  app.post('/api/tacview/stream', (req: Request, res: Response) => {
    const clientIp = resolveClientIp(req);
    const rawClientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
    const clientKey =
      rawClientId && /^[a-zA-Z0-9_-]{8,80}$/.test(rawClientId) ? `${clientIp}:${rawClientId}` : '';

    const fail = (status: number, publicError: string, logDetail?: string): void => {
      if (logDetail) console.warn(`Tacview relay: ${logDetail}`);
      if (!res.writableEnded && !res.destroyed) {
        res.status(status).json({ error: publicError });
      }
    };

    if (!streamAttemptLimiter.allow(clientIp)) {
      fail(429, 'Too many telemetry stream attempts from this client. Try again shortly.');
      return;
    }

    if (req.body?.host !== undefined || req.body?.port !== undefined || req.body?.password !== undefined) {
      fail(403, 'Arbitrary host/port connections are disabled. Select a preselected server.');
      return;
    }

    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId.trim() : '';
    if (!serverId || !/^[a-zA-Z0-9._-]{1,64}$/.test(serverId)) {
      fail(400, 'A valid preselected serverId is required.');
      return;
    }

    const cfg = getOperatorConfig();
    const targetServer = cfg.servers.find((srv) => srv.id === serverId);
    if (!targetServer) {
      fail(403, 'That server is not registered in the operator configuration.');
      return;
    }

    if (targetServer.kind !== 'TACVIEW_ACMI' || !targetServer.host) {
      fail(400, `Server "${targetServer.name}" is a local simulation, not a Tacview ACMI socket.`);
      return;
    }

    const host = targetServer.host;
    const port = targetServer.port ?? 42674;
    const safePassword = (targetServer.password ?? '').replace(/[\r\n\0]/g, '').slice(0, 128);

    const allowedPortSet = new Set(cfg.whitelist.allowedPorts);
    if (!Number.isInteger(port) || !allowedPortSet.has(port)) {
      fail(
        403,
        `Server "${targetServer.name}" is not permitted by the operator whitelist.`,
        `configured port ${port} for "${targetServer.name}" is not whitelisted`
      );
      return;
    }

    if (!isHostAndPortWhitelisted(host, port, cfg.whitelist)) {
      fail(
        403,
        `Server "${targetServer.name}" is not permitted by the operator whitelist.`,
        `configured endpoint ${host}:${port} is not whitelisted`
      );
      return;
    }

    if (res.destroyed || res.writableEnded) return;

    // Supersede any previous active stream from the same browser session
    // before checking limits, so a tab switching servers frees its slot.
    if (clientKey) {
      activeStreamByClientId.get(clientKey)?.cleanup();
    }

    if ((activeStreamsByIp.get(clientIp) ?? 0) >= MAX_STREAMS_PER_IP) {
      fail(429, 'Too many active telemetry streams from this client.');
      return;
    }
    if (activeStreamsTotal >= MAX_STREAMS_TOTAL) {
      fail(503, 'The relay is at capacity. Try again shortly.');
      return;
    }

    // Join the existing hub for this server, or create it. This block is
    // synchronous, so concurrent viewers cannot race into two upstreams.
    // Viewer-selected ground visibility, clamped to the operator ceiling.
    // Requesting more than the policy allows is never honoured.
    const requestedGround = req.body?.groundUnits ?? req.query.groundUnits;
    const effectiveGround = effectiveGroundPolicy(requestedGround, targetServer.groundUnits);
    const groundFilter =
      effectiveGround.friendly && effectiveGround.enemy
        ? null
        : new GroundVisibilityFilter(effectiveGround);

    let hub = upstreamHubs.get(serverId);
    if (
      hub &&
      (hub.groundUnits.friendly !== targetServer.groundUnits.friendly ||
        hub.groundUnits.enemy !== targetServer.groundUnits.enemy)
    ) {
      // Operator changed the visibility policy: existing viewers were
      // admitted under the old ceiling, so drain the hub rather than let
      // a tightened policy leak through established subscriptions.
      console.warn(
        `Tacview relay: "${targetServer.name}" ground-unit policy changed; restarting upstream.`
      );
      closeHub(hub, {
        status: 503,
        publicError: 'Server configuration changed. Reconnect.',
      });
      hub = undefined;
    }
    const isNewHub = hub === undefined;
    if (!hub) {
      hub = {
        serverId,
        groundUnits: { ...targetServer.groundUnits },
        name: targetServer.name,
        host,
        port,
        password: safePassword,
        subscribers: new Set<Subscriber>(),
        socket: null,
        decoder: new StringDecoder('utf8'),
        snapshot: new AcmiSnapshot(),
        verified: false,
        initialBuffer: '',
        closed: false,
        connectTimer: null,
        handshakeTimer: null,
        idleTimer: null,
        startedAt: Date.now(),
        peakSubscribers: 0,
        upstreamBytes: 0,
      };
      upstreamHubs.set(serverId, hub);
    } else if (hub.host !== host || hub.port !== port) {
      // Operator reconfigured the endpoint mid-flight: keep the single
      // existing upstream until it drains, rather than opening a second.
      console.warn(
        `Tacview relay: "${targetServer.name}" endpoint changed while upstream is active; new endpoint applies after current viewers leave.`
      );
    }
    if (hub.idleTimer) {
      clearTimeout(hub.idleTimer);
      hub.idleTimer = null;
    }

    activeStreamsByIp.set(clientIp, (activeStreamsByIp.get(clientIp) ?? 0) + 1);
    activeStreamsTotal += 1;

    const subscriber: Subscriber = {
      res,
      groundFilter,
      clientIp,
      clientKey,
      hub,
      headersSent: false,
      cleanedUp: false,
      keepaliveTimer: null,
      entry: { cleanup: () => subscriber.cleanup() },
      cleanup: () => {
        if (subscriber.cleanedUp) return;
        subscriber.cleanedUp = true;
        if (subscriber.keepaliveTimer) clearInterval(subscriber.keepaliveTimer);

        const cur = activeStreamsByIp.get(clientIp) ?? 1;
        if (cur <= 1) activeStreamsByIp.delete(clientIp);
        else activeStreamsByIp.set(clientIp, cur - 1);
        activeStreamsTotal = Math.max(0, activeStreamsTotal - 1);
        activeStreamEntries.delete(subscriber.entry);
        if (clientKey && activeStreamByClientId.get(clientKey) === subscriber.entry) {
          activeStreamByClientId.delete(clientKey);
        }

        hub.subscribers.delete(subscriber);
        scheduleIdleClose(hub);

        if (!res.writableEnded && !res.destroyed) {
          if (!subscriber.headersSent) {
            subscriber.headersSent = true;
            res.status(499).end();
          } else {
            res.end();
          }
        }
      },
      writeRaw: (payload: string) => {
        if (subscriber.cleanedUp) return;
        if (res.writableEnded || res.destroyed) {
          subscriber.cleanup();
          return;
        }
        res.write(payload);
        // Slow-consumer eviction: never let one stalled viewer buffer
        // without bound, and never pause the shared upstream for them.
        if (res.writableLength > MAX_SUBSCRIBER_BUFFER_BYTES) {
          console.warn('Tacview relay: disconnecting slow telemetry consumer.');
          subscriber.cleanup();
        }
      },
      sendHeaders: () => {
        if (subscriber.headersSent || subscriber.cleanedUp) return;
        subscriber.headersSent = true;
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        subscriber.keepaliveTimer = setInterval(() => {
          subscriber.writeRaw(': keepalive\n\n');
        }, 20000);
        subscriber.keepaliveTimer.unref?.();
      },
      fail: (status: number, publicError: string) => {
        if (!subscriber.cleanedUp && !res.writableEnded && !res.destroyed) {
          if (!subscriber.headersSent) {
            subscriber.headersSent = true;
            res.status(status).json({ error: publicError });
          } else {
            res.write(
              `event: error\ndata: ${JSON.stringify({ error: publicError })}\n\n`
            );
          }
        }
        subscriber.cleanup();
      },
    };

    hub.subscribers.add(subscriber);
    hub.peakSubscribers = Math.max(hub.peakSubscribers, hub.subscribers.size);
    activeStreamEntries.add(subscriber.entry);
    if (clientKey) activeStreamByClientId.set(clientKey, subscriber.entry);
    res.on('close', subscriber.cleanup);
    req.on('aborted', subscriber.cleanup);

    if (hub.verified) {
      // Late joiner: merged snapshot first, then live chunks. Synchronous,
      // so no upstream chunk can interleave between snapshot and subscribe.
      subscriber.sendHeaders();
      subscriber.writeRaw(
        `event: acmi\ndata: ${JSON.stringify({ chunk: snapshotChunkFor(hub, subscriber) })}\n\n`
      );
    } else if (isNewHub) {
      void resolveAndStartUpstream(hub, cfg.whitelist.allowPrivate);
    }
    // Otherwise the hub is still connecting; startUpstream sends headers
    // plus snapshot to every waiting subscriber once verified.
  });

  const httpServer = http.createServer(app);

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    // Rate-limit filesystem access (static assets and the SPA fallback).
    // Separate limiter instances so a fallback request, which passes the
    // static middleware first, is not double-counted against one bucket.
    // API/health routes are registered earlier and never reach these, so
    // container health checks are unaffected.
    app.use(createStaticRateLimiter(), express.static(distPath));
    // Express 5 / path-to-regexp v8: bare '*' wildcards are rejected;
    // a named splat is required for the SPA fallback.
    app.get('/*splat', createStaticRateLimiter(), (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error('Linesman GCI server error:', err);
    process.exitCode = 1;
  });

  const shutdown = (signal: string): void => {
    console.log(`Received ${signal}; closing Linesman GCI server.`);
    for (const hub of [...upstreamHubs.values()]) closeHub(hub);
    for (const entry of [...activeStreamEntries]) entry.cleanup();
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  httpServer.listen(PORT, HOST, () => {
    console.log(
      `Linesman GCI server listening on http://${HOST}:${PORT} (${IS_PRODUCTION ? 'production' : 'development'})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start Linesman GCI server:', err);
  process.exit(1);
});
