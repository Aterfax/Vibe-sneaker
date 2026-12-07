import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * Integration test for shared-upstream fan-out: a fake Tacview server counts
 * upstream connections while several HTTP viewers subscribe through the real
 * relay. Exactly one upstream socket must serve all of them, late joiners
 * must receive a merged snapshot, and the upstream must close after the
 * last viewer leaves (plus the configured idle grace).
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(repoRoot, 'config', 'fanout-test.local.json');

let upstream: net.Server;
let upstreamConnections = 0;
let upstreamSockets = new Set<net.Socket>();
let upstreamPort = 0;
let relay: ChildProcess;
let relayPort = 0;

const INITIAL =
  'XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nFileType=text/acmi/tacview\nFileVersion=2.2\n' +
  '0,ReferenceLongitude=41,ReferenceLatitude=42,ReferenceTime=2026-12-07T14:00:00Z\n' +
  '#100\n' +
  'abc,Name=Viper,Type=Air+FixedWing,Coalition=Blue,T=0.1|0.2|3000\n';

function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) resolve();
      else if (Date.now() - started > timeoutMs) reject(new Error('waitFor timed out'));
      else setTimeout(tick, 20);
    };
    tick();
  });
}

interface Viewer {
  text: () => string;
  close: () => void;
}

async function openViewer(clientId: string): Promise<Viewer> {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverId: 'fake', clientId }),
    signal: controller.signal,
  });
  assert.equal(res.status, 200);
  assert.ok(res.body);
  let collected = '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        collected += decoder.decode(value, { stream: true });
      }
    } catch {
      // Aborted by close().
    }
  })();
  return {
    text: () => collected,
    close: () => controller.abort(),
  };
}

before(async () => {
  upstream = net.createServer((socket) => {
    upstreamConnections += 1;
    upstreamSockets.add(socket);
    socket.on('close', () => upstreamSockets.delete(socket));
    socket.on('error', () => undefined);
    socket.once('data', () => socket.write(INITIAL));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as net.AddressInfo).port;

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      whitelist: { mode: 'open', allowedHosts: [], allowedPorts: [upstreamPort], allowPrivate: true },
      servers: [
        {
          id: 'fake',
          name: 'Fake Tacview',
          kind: 'TACVIEW_ACMI',
          host: '127.0.0.1',
          port: upstreamPort,
          theaterId: 'caucasus',
        },
      ],
    })
  );

  relayPort = 19000 + Math.floor(Math.random() * 2000);
  relay = spawn(process.execPath, ['server.ts'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(relayPort),
      TACVIEW_CONFIG_PATH: 'config/fanout-test.local.json',
      UPSTREAM_IDLE_GRACE_MS: '150',
      MAX_SUBSCRIBER_BUFFER_BYTES: '262144',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let relayLog = '';
  relay.stdout?.on('data', (d: Buffer) => (relayLog += d.toString()));
  relay.stderr?.on('data', (d: Buffer) => (relayLog += d.toString()));

  const deadline = Date.now() + 10000;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${relayPort}/api/health`);
      if (res.ok) break;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error(`Relay did not start. Log:\n${relayLog}`);
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  relay.kill('SIGTERM');
  for (const socket of upstreamSockets) socket.destroy();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  fs.rmSync(configPath, { force: true });
});

describe('shared upstream fan-out', () => {
  test('many viewers share one upstream; late joiner gets merged snapshot; upstream closes after last viewer', async () => {
    const viewerA = await openViewer('viewer-aaaa');
    const viewerB = await openViewer('viewer-bbbb');
    await waitFor(() => viewerA.text().includes('Viper') && viewerB.text().includes('Viper'));
    assert.equal(upstreamConnections, 1, 'two viewers must share one upstream socket');

    // Live delta reaches both viewers through the single upstream.
    for (const socket of upstreamSockets) socket.write('#101\nabc,T=0.11||3100\n');
    await waitFor(
      () => viewerA.text().includes('0.11') && viewerB.text().includes('0.11')
    );
    assert.equal(upstreamConnections, 1);

    // Late joiner: snapshot must carry merged state (Name/Type from the
    // initial definition, position merged from the partial delta, globals).
    const viewerC = await openViewer('viewer-cccc');
    await waitFor(() => viewerC.text().includes('Viper'));
    assert.match(viewerC.text(), /ReferenceLongitude=41/);
    assert.match(viewerC.text(), /Name=Viper/);
    assert.match(viewerC.text(), /Type=Air\+FixedWing/);
    assert.match(viewerC.text(), /T=0\.11\|0\.2\|3100/);
    assert.equal(upstreamConnections, 1, 'late joiner must not open a second upstream');

    // One viewer leaving keeps the upstream alive for the rest.
    viewerA.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(upstreamSockets.size, 1);

    // Last viewer leaving closes the upstream after the idle grace.
    viewerB.close();
    viewerC.close();
    await waitFor(() => upstreamSockets.size === 0);
    assert.equal(upstreamConnections, 1);
  });

  test('a slow consumer is evicted without disturbing other viewers or the upstream', async () => {
    // Slow viewer: completes the request but never reads the body.
    const slowController = new AbortController();
    const slowRes = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverId: 'fake', clientId: 'viewer-slow' }),
      signal: slowController.signal,
    });
    assert.equal(slowRes.status, 200);
    const fastViewer = await openViewer('viewer-fast');
    try {
      await waitFor(() => fastViewer.text().includes('Viper'));
      const connectionsBefore = upstreamConnections;

      // Flood ~15 MB of deltas. The test relay's subscriber cap is
      // 256 KiB, but loopback kernel buffers can absorb several MB
      // before Node's writableLength grows, so the flood must be far
      // larger than the cap plus worst-case socket buffers or the
      // eviction never triggers on some hosts (observed in CI).
      const filler = `#200\nabc,T=0.2|0.2|3000,CallSign=${'x'.repeat(60000)}\n`;
      const floodChunks = 256;
      for (let i = 0; i < floodChunks; i++) {
        for (const socket of upstreamSockets) socket.write(filler);
        await new Promise((r) => setTimeout(r, 2));
      }
      for (const socket of upstreamSockets) socket.write('#201\nabc,CallSign=AfterFlood\n');
      await waitFor(() => fastViewer.text().includes('AfterFlood'), 15000);
      assert.equal(upstreamConnections, connectionsBefore, 'flood must not churn the upstream');
      assert.equal(upstreamSockets.size, 1);

      // The slow viewer's stream was ended by the server: reading it now
      // terminates instead of delivering the full flood indefinitely.
      assert.ok(slowRes.body);
      const reader = slowRes.body.getReader();
      let slowBytes = 0;
      const slowDeadline = Date.now() + 10000;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        slowBytes += value.byteLength;
        if (Date.now() > slowDeadline) throw new Error('slow viewer stream was not ended');
      }
      assert.ok(
        slowBytes < floodChunks * filler.length,
        'slow viewer must be cut before the full flood'
      );
    } finally {
      // Always drain, even on failure, so a failure here cannot cascade
      // into the next test via a still-open upstream.
      fastViewer.close();
      slowController.abort();
    }
    await waitFor(() => upstreamSockets.size === 0);
  });

  test('malformed and oversized JSON get JSON errors, not HTML stack pages', async () => {
    const malformed = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad',
    });
    assert.equal(malformed.status, 400);
    assert.match(malformed.headers.get('content-type') ?? '', /application\/json/);
    assert.deepEqual(await malformed.json(), { error: 'Malformed JSON request body.' });

    const oversized = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverId: 'x'.repeat(9000) }),
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), { error: 'Request body too large.' });
  });

  test('a viewer after full drain opens a fresh upstream', async () => {
    const beforeCount = upstreamConnections;
    const viewer = await openViewer('viewer-dddd');
    await waitFor(() => viewer.text().includes('Viper'));
    assert.equal(upstreamConnections, beforeCount + 1);
    viewer.close();
    await waitFor(() => upstreamSockets.size === 0);
  });
});
