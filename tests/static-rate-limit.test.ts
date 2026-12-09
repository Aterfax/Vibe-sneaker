import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Integration tests for production static-file rate limiting
 * (CodeQL js/missing-rate-limiting): requests under the limit pass, excess
 * requests get 429, spoofed X-Forwarded-For does not evade the limit when
 * TRUST_PROXY is unset, an arbitrary CLIENT_IP_HEADER (e.g. cf-connecting-ip)
 * is respected as the bucket key when a trusted proxy is declared, and the
 * health endpoint is never limited.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 5;

interface RunningServer {
  process: ChildProcess;
  port: number;
}

async function startServer(env: Record<string, string>): Promise<RunningServer> {
  const port = 23000 + Math.floor(Math.random() * 2000);
  const server = spawn(process.execPath, ['server.ts'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      STATIC_REQUESTS_PER_MINUTE: String(LIMIT),
      TRUSTED_PROXY_IPS: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout?.on('data', (d: Buffer) => (log += d.toString()));
  server.stderr?.on('data', (d: Buffer) => (log += d.toString()));
  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`Server did not start. Log:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return { process: server, port };
}

async function fetchStatus(port: number, headers: Record<string, string>): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/deep/link`, { headers });
  await res.text();
  return res.status;
}

describe('static file rate limiting (integration)', () => {
  let server: RunningServer;

  before(async () => {
    server = await startServer({ TRUST_PROXY: 'false', CLIENT_IP_HEADER: '' });
  });

  after(() => {
    server.process.kill('SIGTERM');
  });

  test('SPA fallback allows up to the limit, then 429; XFF spoofing does not evade; health unaffected', async () => {
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(server.port, {
        'X-Forwarded-For': `203.0.113.${i + 1}`,
      });
      // 200 when dist/ is built, 404 when it is not; never 429 under limit.
      assert.notEqual(status, 429, `request ${i + 1} should not be rate limited`);
    }

    const res = await fetch(`http://127.0.0.1:${server.port}/deep/link`, {
      headers: { 'X-Forwarded-For': '203.0.113.99' },
    });
    assert.equal(res.status, 429);
    assert.match(await res.text(), /Too many requests/);

    // Health checks are registered before the static limiter and must keep
    // working even with the static budget exhausted.
    const health = await fetch(`http://127.0.0.1:${server.port}/api/health`);
    assert.equal(health.status, 200);
    await health.text();
  });
});

describe('static file rate limiting with CLIENT_IP_HEADER (integration)', () => {
  let server: RunningServer;

  before(async () => {
    server = await startServer({
      TRUST_PROXY: 'true',
      CLIENT_IP_HEADER: 'cf-connecting-ip',
    });
  });

  after(() => {
    server.process.kill('SIGTERM');
  });

  test('cf-connecting-ip keys separate buckets; XFF cannot evade; invalid header falls back safely', async () => {
    const clientA = '198.51.100.10';
    const clientB = '198.51.100.11';

    // Exhaust client A's bucket. Rotating spoofed X-Forwarded-For values
    // must not move the request to a fresh bucket: cf-connecting-ip wins.
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(server.port, {
        'CF-Connecting-IP': clientA,
        'X-Forwarded-For': `203.0.113.${i + 1}`,
      });
      assert.notEqual(status, 429, `client A request ${i + 1} should not be rate limited`);
    }
    assert.equal(
      await fetchStatus(server.port, {
        'CF-Connecting-IP': clientA,
        'X-Forwarded-For': '203.0.113.99',
      }),
      429,
      'client A excess request should be rate limited despite spoofed XFF'
    );

    // A different cf-connecting-ip has its own bucket, even when its
    // X-Forwarded-For claims to be the exhausted client A.
    assert.notEqual(
      await fetchStatus(server.port, {
        'CF-Connecting-IP': clientB,
        'X-Forwarded-For': clientA,
      }),
      429,
      'client B should not share client A bucket'
    );

    // Invalid cf-connecting-ip falls back to X-Forwarded-For (existing
    // getClientIp semantics): requests key on the XFF bucket, so varying
    // the garbage header value does not evade the limit.
    const fallbackClient = '198.51.100.12';
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(server.port, {
        'CF-Connecting-IP': `not-an-ip-${i}`,
        'X-Forwarded-For': fallbackClient,
      });
      assert.notEqual(status, 429, `fallback request ${i + 1} should not be rate limited`);
    }
    assert.equal(
      await fetchStatus(server.port, {
        'CF-Connecting-IP': 'still-not-an-ip',
        'X-Forwarded-For': fallbackClient,
      }),
      429,
      'invalid cf-connecting-ip should fall back to the XFF bucket'
    );

    // Invalid cf-connecting-ip with no usable XFF falls back to the socket
    // address: a single shared bucket, so rotating garbage values neither
    // errors nor evades the limit.
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(server.port, {
        'CF-Connecting-IP': `garbage-${i}`,
      });
      assert.notEqual(status, 429, `socket-fallback request ${i + 1} should not be rate limited`);
      assert.ok(status < 500, `socket-fallback request ${i + 1} should not error`);
    }
    assert.equal(
      await fetchStatus(server.port, { 'CF-Connecting-IP': 'garbage-again' }),
      429,
      'invalid cf-connecting-ip without XFF should share the socket-address bucket'
    );
  });
});

describe('static file rate limiting with TRUSTED_PROXY_IPS (integration)', () => {
  // The test client connects from 127.0.0.1, so listing it makes the test
  // client a trusted proxy peer; listing only another address makes it an
  // untrusted direct client whose forwarded headers must be ignored.
  let untrustedPeer: RunningServer;
  let trustedPeer: RunningServer;

  before(async () => {
    untrustedPeer = await startServer({
      TRUST_PROXY: 'true',
      CLIENT_IP_HEADER: 'cf-connecting-ip',
      TRUSTED_PROXY_IPS: '192.0.2.1',
    });
    trustedPeer = await startServer({
      // No TRUST_PROXY boolean: the allowlist alone declares trust.
      TRUST_PROXY: 'false',
      CLIENT_IP_HEADER: 'cf-connecting-ip',
      TRUSTED_PROXY_IPS: '127.0.0.0/8',
    });
  });

  after(() => {
    untrustedPeer.process.kill('SIGTERM');
    trustedPeer.process.kill('SIGTERM');
  });

  test('peer not in allowlist: spoofed headers ignored despite TRUST_PROXY=true', async () => {
    // Every request claims a different client via both headers; all must
    // bucket on the socket address, so the limit still bites.
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(untrustedPeer.port, {
        'CF-Connecting-IP': `198.51.100.${i + 1}`,
        'X-Forwarded-For': `203.0.113.${i + 1}`,
      });
      assert.notEqual(status, 429, `request ${i + 1} should not be rate limited`);
    }
    assert.equal(
      await fetchStatus(untrustedPeer.port, {
        'CF-Connecting-IP': '198.51.100.99',
        'X-Forwarded-For': '203.0.113.99',
      }),
      429,
      'untrusted peer must not evade the limit by spoofing forwarded headers'
    );
  });

  test('peer in allowlist: header honoured without TRUST_PROXY boolean', async () => {
    const clientA = '198.51.100.20';
    const clientB = '198.51.100.21';
    for (let i = 0; i < LIMIT; i++) {
      const status = await fetchStatus(trustedPeer.port, {
        'CF-Connecting-IP': clientA,
      });
      assert.notEqual(status, 429, `client A request ${i + 1} should not be rate limited`);
    }
    assert.equal(
      await fetchStatus(trustedPeer.port, { 'CF-Connecting-IP': clientA }),
      429,
      'exhausted client A bucket should be limited'
    );
    assert.notEqual(
      await fetchStatus(trustedPeer.port, { 'CF-Connecting-IP': clientB }),
      429,
      'client B should have its own bucket via the trusted peer'
    );
  });
});
