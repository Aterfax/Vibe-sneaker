import 'dotenv/config';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  AttemptRateLimiter,
  getClientIp,
  isHostAndPortWhitelisted,
  isPrivateOrRestrictedIp,
  parseBooleanEnv,
  parseBoundedInt,
  sanitizeHostInput,
  toPublicRelayPolicy,
  toPublicServerList,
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
const MAX_STREAMS_PER_IP = parseBoundedInt(process.env.MAX_STREAMS_PER_IP, 10, 1, 1000);
const MAX_STREAMS_TOTAL = parseBoundedInt(process.env.MAX_STREAMS_TOTAL, 50, 1, 10000);
const STREAM_ATTEMPTS_PER_MINUTE = parseBoundedInt(
  process.env.STREAM_ATTEMPTS_PER_MINUTE,
  30,
  1,
  100000
);
const DEFAULT_ALLOWED_HOSTS = ['*.hoggitworld.com', 'atwar.online'];
const DEFAULT_ALLOWED_PORTS = [42674, 42675, 42676, 42677, 42678, 42679, 42680];
const CONNECT_TIMEOUT_MS = 7000;
const HANDSHAKE_VERIFY_TIMEOUT_MS = 6000;
const MAX_BANNER_BYTES = 8192;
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

      if (kind === 'LOCAL_SIM') {
        servers.push({
          id,
          name,
          kind,
          theaterId,
          notes: typeof rec.notes === 'string' ? rec.notes : undefined,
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
        "img-src 'self' data: https://server.arcgisonline.com",
        "connect-src 'self'",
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

  // Strict serverId-only stream relay: clients cannot pass arbitrary hosts, ports, or credentials
  app.post('/api/tacview/stream', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req.headers['x-forwarded-for'], req.socket.remoteAddress, TRUST_PROXY);
    const rawClientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
    const clientKey =
      rawClientId && /^[a-zA-Z0-9_-]{8,80}$/.test(rawClientId) ? `${clientIp}:${rawClientId}` : '';

    let clientAborted = false;
    const onEarlyAbort = () => {
      clientAborted = true;
    };
    res.on('close', onEarlyAbort);
    req.on('aborted', onEarlyAbort);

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
      fail(
        403,
        'Arbitrary host/port connections are disabled. Select a preselected server.'
      );
      return;
    }

    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId.trim() : '';
    if (!serverId || !/^[a-zA-Z0-9._-]{1,64}$/.test(serverId)) {
      fail(400, 'A valid preselected serverId is required.');
      return;
    }

    const cfg = getOperatorConfig();
    const targetServer = cfg.servers.find((s) => s.id === serverId);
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

    // Supersede any previous active stream from the same browser session before checking limits
    if (clientKey) {
      activeStreamByClientId.get(clientKey)?.cleanup();
    }

    const checkStreamCaps = (): boolean => {
      if ((activeStreamsByIp.get(clientIp) ?? 0) >= MAX_STREAMS_PER_IP) {
        fail(429, 'Too many active telemetry streams from this client.');
        return false;
      }
      if (activeStreamsTotal >= MAX_STREAMS_TOTAL) {
        fail(503, 'The relay is at capacity. Try again shortly.');
        return false;
      }
      return true;
    };

    if (!checkStreamCaps()) return;

    const allowPrivate = cfg.whitelist.allowPrivate;

    let resolvedIp: string;
    let resolvedFamily: number;
    try {
      if (net.isIP(host) !== 0) {
        if (!allowPrivate && isPrivateOrRestrictedIp(host)) {
          fail(403, 'Connections to private, loopback, or link-local addresses are blocked.');
          return;
        }
        resolvedIp = host;
        resolvedFamily = net.isIP(host);
      } else {
        const records = await dns.lookup(host, { all: true });
        if (records.length === 0) {
          fail(502, `Could not resolve "${targetServer.name}".`, `DNS returned no addresses for ${host}`);
          return;
        }
        if (!allowPrivate) {
          for (const rec of records) {
            if (isPrivateOrRestrictedIp(rec.address)) {
              fail(
                403,
                `Server "${targetServer.name}" resolved to a restricted internal/private address.`,
                `${host} resolved to restricted address ${rec.address}`
              );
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
      if (!clientAborted && !res.writableEnded) {
        fail(
          502,
          `Could not resolve "${targetServer.name}".`,
          `DNS lookup for ${host} failed: ${err instanceof Error ? err.message : 'unknown error'}`
        );
      }
      return;
    }

    if (clientAborted || res.destroyed || res.writableEnded) {
      return;
    }

    // Acquire stream slots (re-check after async DNS in case concurrent requests arrived)
    if (clientKey) {
      activeStreamByClientId.get(clientKey)?.cleanup();
    }
    if (!checkStreamCaps()) return;
    activeStreamsByIp.set(clientIp, (activeStreamsByIp.get(clientIp) ?? 0) + 1);
    activeStreamsTotal += 1;

    let headersSent = false;
    let verifiedTacview = false;
    let initialBuffer = '';
    let cleanedUp = false;
    let awaitingDrain = false;
    const decoder = new StringDecoder('utf8');

    const socket = net.createConnection({
      host: resolvedIp,
      port,
      family: resolvedFamily,
    });

    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = null;

    const entry: ActiveStreamEntry = {
      cleanup: () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (connectTimer) clearTimeout(connectTimer);
        if (handshakeTimer) clearTimeout(handshakeTimer);
        if (keepaliveTimer) clearInterval(keepaliveTimer);
        socket.destroy();

        const cur = activeStreamsByIp.get(clientIp) ?? 1;
        if (cur <= 1) activeStreamsByIp.delete(clientIp);
        else activeStreamsByIp.set(clientIp, cur - 1);
        activeStreamsTotal = Math.max(0, activeStreamsTotal - 1);
        activeStreamEntries.delete(entry);

        if (clientKey && activeStreamByClientId.get(clientKey) === entry) {
          activeStreamByClientId.delete(clientKey);
        }

        if (!res.writableEnded && !res.destroyed) {
          if (!headersSent) {
            headersSent = true;
            res.status(499).end();
          } else {
            res.end();
          }
        }
      },
    };
    activeStreamEntries.add(entry);

    if (clientKey) {
      activeStreamByClientId.set(clientKey, entry);
    }

    res.off('close', onEarlyAbort);
    req.off('aborted', onEarlyAbort);
    res.on('close', entry.cleanup);
    req.on('aborted', entry.cleanup);

    // Respect downstream backpressure: pause the upstream socket while the
    // HTTP response buffer is full instead of buffering without bound.
    const writeToClient = (payload: string): void => {
      if (res.writableEnded || res.destroyed) {
        entry.cleanup();
        return;
      }
      if (!res.write(payload) && !awaitingDrain) {
        awaitingDrain = true;
        socket.pause();
        res.once('drain', () => {
          awaitingDrain = false;
          if (!cleanedUp) socket.resume();
        });
      }
    };

    const failStream = (status: number, publicError: string, logDetail?: string): void => {
      if (logDetail) console.warn(`Tacview relay: ${logDetail}`);
      if (!headersSent && !res.writableEnded && !res.destroyed) {
        headersSent = true;
        res.status(status).json({ error: publicError });
      }
      entry.cleanup();
    };

    connectTimer = setTimeout(() => {
      if (!verifiedTacview && !cleanedUp) {
        failStream(
          504,
          `Timed out connecting to "${targetServer.name}".`,
          `connect timeout to ${host}:${port}`
        );
      }
    }, CONNECT_TIMEOUT_MS);

    socket.on('connect', () => {
      if (cleanedUp) {
        socket.destroy();
        return;
      }
      if (connectTimer) clearTimeout(connectTimer);
      const handshake = `XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nLinesman-GCI\n${safePassword}\0`;
      socket.write(handshake);

      handshakeTimer = setTimeout(() => {
        if (!verifiedTacview && !cleanedUp) {
          failStream(
            502,
            `"${targetServer.name}" did not return a valid Tacview ACMI telemetry stream.`,
            `${host}:${port} sent no recognisable Tacview banner`
          );
        }
      }, HANDSHAKE_VERIFY_TIMEOUT_MS);
    });

    socket.on('data', (chunk: Buffer) => {
      if (cleanedUp) return;
      // StringDecoder holds partial multi-byte sequences across TCP chunks.
      const text = decoder.write(chunk);
      if (!verifiedTacview) {
        initialBuffer += text;
        if (looksLikeTacviewBanner(initialBuffer)) {
          verifiedTacview = true;
          if (handshakeTimer) clearTimeout(handshakeTimer);
          headersSent = true;
          res.status(200);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders();
          writeToClient(`event: acmi\ndata: ${JSON.stringify({ chunk: initialBuffer })}\n\n`);
          initialBuffer = '';
          keepaliveTimer = setInterval(() => {
            if (!awaitingDrain) writeToClient(': keepalive\n\n');
          }, 20000);
        } else if (initialBuffer.length > MAX_BANNER_BYTES) {
          failStream(
            502,
            `"${targetServer.name}" returned an unrecognized protocol banner (expected Tacview ACMI).`,
            `${host}:${port} banner exceeded ${MAX_BANNER_BYTES} bytes without matching`
          );
        }
        return;
      }

      if (text) {
        writeToClient(`event: acmi\ndata: ${JSON.stringify({ chunk: text })}\n\n`);
      }
    });

    socket.on('error', (err) => {
      if (cleanedUp) return;
      if (!headersSent && !res.writableEnded) {
        failStream(
          502,
          `Connection to "${targetServer.name}" failed.`,
          `socket error for ${host}:${port}: ${err.message}`
        );
      } else {
        if (!res.writableEnded && !res.destroyed) {
          writeToClient(
            `event: error\ndata: ${JSON.stringify({ error: 'Upstream telemetry connection failed.' })}\n\n`
          );
        }
        entry.cleanup();
      }
    });

    socket.on('close', () => {
      if (cleanedUp) return;
      if (!headersSent && !res.writableEnded) {
        failStream(
          502,
          `"${targetServer.name}" closed the connection before streaming.`,
          `${host}:${port} closed before banner verification`
        );
      } else {
        entry.cleanup();
      }
    });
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
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error('Linesman GCI server error:', err);
    process.exitCode = 1;
  });

  const shutdown = (signal: string): void => {
    console.log(`Received ${signal}; closing Linesman GCI server.`);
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
