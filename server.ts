import 'dotenv/config';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const DEFAULT_ALLOWED_HOSTS = ['*.hoggitworld.com', 'atwar.online'];
const DEFAULT_ALLOWED_PORTS = [42674, 42675, 42676, 42677, 42678, 42679, 42680];
const MAX_STREAMS_PER_IP = 10;
const CONNECT_TIMEOUT_MS = 7000;
const HANDSHAKE_VERIFY_TIMEOUT_MS = 6000;
const DEFAULT_CONFIG_PATH = path.resolve(__dirname, 'config', 'servers.json');

interface OperatorServerEntry {
  id: string;
  name: string;
  kind: 'TACVIEW_ACMI' | 'LOCAL_SIM';
  host?: string;
  port?: number;
  password?: string;
  theaterId: string;
  notes?: string;
}

interface OperatorWhitelistConfig {
  mode: 'strict' | 'open';
  allowedHosts: string[];
  allowedPorts: number[];
  allowPrivate: boolean;
}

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
    console.warn(`Unable to read operator config at ${configPath}:`, err instanceof Error ? err.message : err);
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
    const list = envAllowlist.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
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
  if (Array.isArray(parsed.servers)) {
    for (const item of parsed.servers) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const kind = rec.kind === 'LOCAL_SIM' ? 'LOCAL_SIM' : rec.kind === 'TACVIEW_ACMI' ? 'TACVIEW_ACMI' : null;
      const theaterId = typeof rec.theaterId === 'string' ? rec.theaterId.trim() : 'caucasus';
      if (!id || !name || !kind) continue;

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

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function matchesIpv4Cidr(ip: string, cidr: string): boolean {
  const [netStr, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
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
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrRestrictedIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrRestrictedIpv4(ip);
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true;
    }
    if (lower.startsWith('ff')) return true;
    if (lower.startsWith('::ffff:')) {
      const mappedV4 = lower.slice(7);
      if (net.isIP(mappedV4) === 4) {
        return isPrivateOrRestrictedIpv4(mappedV4);
      }
      return true;
    }
    return false;
  }
  return true;
}

function isHostAndPortWhitelisted(host: string, port: number, wl: OperatorWhitelistConfig): boolean {
  if (wl.mode === 'open') return true;
  const lowerHost = host.toLowerCase();

  for (const pat of wl.allowedHosts) {
    let patHost = pat;
    let patPort: number | null = null;
    const colonIdx = pat.lastIndexOf(':');
    if (colonIdx > 0 && !pat.includes(']')) {
      const maybePort = Number(pat.slice(colonIdx + 1));
      if (Number.isInteger(maybePort) && maybePort > 0 && maybePort <= 65535) {
        patHost = pat.slice(0, colonIdx);
        patPort = maybePort;
      }
    }

    if (patPort !== null && patPort !== port) continue;

    if (patHost.includes('/') && net.isIP(lowerHost) === 4) {
      if (matchesIpv4Cidr(lowerHost, patHost)) return true;
    } else if (patHost.startsWith('*.')) {
      const suffix = patHost.slice(1);
      if (lowerHost.endsWith(suffix) || lowerHost === patHost.slice(2)) return true;
    } else if (lowerHost === patHost) {
      return true;
    }
  }
  return false;
}

function sanitizeHostInput(rawHost: unknown): string | null {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/\\:@?#]/.test(trimmed) && net.isIP(trimmed) !== 6) return null;
  if (net.isIP(trimmed) !== 0) return trimmed;
  if (/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function looksLikeTacviewBanner(text: string): boolean {
  return (
    text.includes('XtraLib.Stream.') ||
    text.includes('Tacview.RealTimeTelemetry.') ||
    text.includes('FileType=text/acmi/tacview') ||
    text.includes('FileVersion=')
  );
}

function toPublicServerList(cfg: OperatorConfig) {
  return cfg.servers.map(({ password: _secret, ...pub }) => pub);
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '8kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/tacview/policy', (_req: Request, res: Response) => {
    const cfg = loadOperatorConfig();
    res.json({
      ...cfg.whitelist,
      configSource: cfg.configSource,
    });
  });

  // Read-only preselected server roster + operator whitelist policy from filesystem
  app.get('/api/tacview/servers', (_req: Request, res: Response) => {
    const cfg = loadOperatorConfig();
    res.json({
      servers: toPublicServerList(cfg),
      policy: {
        ...cfg.whitelist,
        configSource: cfg.configSource,
      },
    });
  });

  // Strict serverId-only stream relay: clients cannot pass arbitrary hosts, ports, or credentials
  app.post('/api/tacview/stream', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rawClientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
    const clientKey =
      rawClientId && /^[a-zA-Z0-9_-]{8,80}$/.test(rawClientId) ? `${clientIp}:${rawClientId}` : '';

    let clientAborted = false;
    const onEarlyAbort = () => {
      clientAborted = true;
    };
    res.on('close', onEarlyAbort);
    req.on('aborted', onEarlyAbort);

    if (req.body?.host !== undefined || req.body?.port !== undefined || req.body?.password !== undefined) {
      res.status(403).json({
        error: 'Arbitrary host/port connections are disabled. Select a server defined in config/servers.json.',
      });
      return;
    }

    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId.trim() : '';
    if (!serverId || !/^[a-zA-Z0-9._-]{1,64}$/.test(serverId)) {
      res.status(400).json({ error: 'A valid preselected serverId is required.' });
      return;
    }

    const cfg = loadOperatorConfig();
    const targetServer = cfg.servers.find((s) => s.id === serverId);
    if (!targetServer) {
      res.status(403).json({
        error: `Server "${serverId}" is not registered in the operator filesystem configuration.`,
      });
      return;
    }

    if (targetServer.kind !== 'TACVIEW_ACMI' || !targetServer.host) {
      res.status(400).json({
        error: `Server "${targetServer.name}" is configured as a local simulation, not a Tacview ACMI socket.`,
      });
      return;
    }

    const host = targetServer.host;
    const port = targetServer.port ?? 42674;
    const safePassword = (targetServer.password ?? '').replace(/[\r\n\0]/g, '').slice(0, 128);

    const allowedPortSet = new Set(cfg.whitelist.allowedPorts);
    if (!Number.isInteger(port) || !allowedPortSet.has(port)) {
      res.status(403).json({
        error: `Configured port ${port} for "${targetServer.name}" is not permitted by the operator whitelist.`,
      });
      return;
    }

    if (!isHostAndPortWhitelisted(host, port, cfg.whitelist)) {
      res.status(403).json({
        error: `Configured server "${host}:${port}" is not permitted by the operator whitelist (${cfg.whitelist.allowedHosts.join(', ')}).`,
      });
      return;
    }

    // Supersede any previous active stream from the same browser session before checking limits
    if (clientKey) {
      const prevEntry = activeStreamByClientId.get(clientKey);
      if (prevEntry) {
        prevEntry.cleanup();
      }
    }

    const currentCount = activeStreamsByIp.get(clientIp) ?? 0;
    if (currentCount >= MAX_STREAMS_PER_IP) {
      res.status(429).json({ error: 'Too many active telemetry streams from this client.' });
      return;
    }

    const allowPrivate = cfg.whitelist.allowPrivate;

    let resolvedIp: string;
    let resolvedFamily: number;
    try {
      if (net.isIP(host) !== 0) {
        if (!allowPrivate && isPrivateOrRestrictedIp(host)) {
          res.status(403).json({ error: 'Connections to private, loopback, or link-local IP addresses are blocked.' });
          return;
        }
        resolvedIp = host;
        resolvedFamily = net.isIP(host);
      } else {
        const records = await dns.lookup(host, { all: true });
        if (records.length === 0) {
          res.status(502).json({ error: `DNS lookup returned no addresses for ${host}.` });
          return;
        }
        if (!allowPrivate) {
          for (const rec of records) {
            if (isPrivateOrRestrictedIp(rec.address)) {
              res.status(403).json({
                error: `Host "${host}" resolved to a restricted internal/private IP address.`,
              });
              return;
            }
          }
        }
        resolvedIp = records[0].address;
        resolvedFamily = records[0].family;
      }
    } catch (err) {
      if (!clientAborted && !res.writableEnded) {
        res.status(502).json({
          error: `Could not resolve host "${host}" (${err instanceof Error ? err.message : 'DNS error'}).`,
        });
      }
      return;
    }

    if (clientAborted || res.destroyed || res.writableEnded) {
      return;
    }

    // Acquire per-IP slot (re-check after async DNS in case concurrent requests arrived)
    if (clientKey) {
      const prevEntry = activeStreamByClientId.get(clientKey);
      if (prevEntry) {
        prevEntry.cleanup();
      }
    }
    const countAfterDns = activeStreamsByIp.get(clientIp) ?? 0;
    if (countAfterDns >= MAX_STREAMS_PER_IP) {
      res.status(429).json({ error: 'Too many active telemetry streams from this client.' });
      return;
    }
    activeStreamsByIp.set(clientIp, countAfterDns + 1);

    let headersSent = false;
    let verifiedTacview = false;
    let initialBuffer = '';
    let cleanedUp = false;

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

    if (clientKey) {
      activeStreamByClientId.set(clientKey, entry);
    }

    res.off('close', onEarlyAbort);
    req.off('aborted', onEarlyAbort);
    res.on('close', entry.cleanup);
    req.on('aborted', entry.cleanup);

    connectTimer = setTimeout(() => {
      if (!verifiedTacview && !cleanedUp) {
        if (!headersSent && !res.writableEnded) {
          headersSent = true;
          res.status(504).json({
            error: `Timed out connecting to Tacview endpoint ${host}:${port}.`,
          });
        }
        entry.cleanup();
      }
    }, CONNECT_TIMEOUT_MS);

    socket.on('connect', () => {
      if (cleanedUp) {
        socket.destroy();
        return;
      }
      if (connectTimer) clearTimeout(connectTimer);
      const handshake = `XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nOverlord-GCI\n${safePassword}\0`;
      socket.write(handshake);

      handshakeTimer = setTimeout(() => {
        if (!verifiedTacview && !cleanedUp) {
          if (!headersSent && !res.writableEnded) {
            headersSent = true;
            res.status(502).json({
              error: `${host}:${port} did not return a valid Tacview ACMI telemetry stream.`,
            });
          }
          entry.cleanup();
        }
      }, HANDSHAKE_VERIFY_TIMEOUT_MS);
    });

    socket.on('data', (chunk: Buffer) => {
      if (cleanedUp) return;
      const text = chunk.toString('utf8');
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
          res.write(`event: acmi\ndata: ${JSON.stringify({ chunk: initialBuffer })}\n\n`);
          initialBuffer = '';
          keepaliveTimer = setInterval(() => {
            if (!res.writableEnded && !res.destroyed) {
              res.write(': keepalive\n\n');
            }
          }, 20000);
        } else if (initialBuffer.length > 4096) {
          if (!headersSent && !res.writableEnded) {
            headersSent = true;
            res.status(502).json({
              error: `${host}:${port} returned an unrecognized protocol banner (expected Tacview ACMI).`,
            });
          }
          entry.cleanup();
        }
        return;
      }

      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: acmi\ndata: ${JSON.stringify({ chunk: text })}\n\n`);
      } else {
        entry.cleanup();
      }
    });

    socket.on('error', (err) => {
      if (cleanedUp) return;
      if (!headersSent && !res.writableEnded) {
        headersSent = true;
        res.status(502).json({
          error: `Tacview socket error for ${host}:${port} (${err.message}).`,
        });
      } else if (!res.writableEnded && !res.destroyed) {
        res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
      }
      entry.cleanup();
    });

    socket.on('close', () => {
      if (cleanedUp) return;
      if (!headersSent && !res.writableEnded) {
        headersSent = true;
        res.status(502).json({
          error: `Tacview server ${host}:${port} closed the connection before streaming.`,
        });
      }
      entry.cleanup();
    });
  });

  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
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

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Overlord GCI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
