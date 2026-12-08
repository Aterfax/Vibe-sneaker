import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AcmiSnapshot,
  GroundVisibilityFilter,
  allowedGroundModes,
  classifyGroundEntity,
  effectiveGroundPolicy,
  groundClassificationAllowed,
  parseGroundUnitPolicy,
} from '../server-utils.ts';
import { clampGroundMode } from '../src/utils/operatorState.ts';

describe('ground unit policy parsing', () => {
  test('absent config allows both sides (backward compatible)', () => {
    assert.deepEqual(parseGroundUnitPolicy(undefined), {
      policy: { friendly: true, enemy: true },
      valid: true,
    });
  });
  test('partial config defaults the missing side to allow', () => {
    assert.deepEqual(parseGroundUnitPolicy({ enemy: false }).policy, {
      friendly: true,
      enemy: false,
    });
  });
  test('malformed config fails closed', () => {
    for (const raw of ['yes', 42, [], { enemy: 'no' }, { friendly: 1 }]) {
      const { policy, valid } = parseGroundUnitPolicy(raw);
      assert.equal(valid, false);
      assert.deepEqual(policy, { friendly: false, enemy: false });
    }
  });
  test('allowed modes and clamping never exceed policy', () => {
    assert.deepEqual(allowedGroundModes({ friendly: true, enemy: false }), ['friendly', 'none']);
    assert.deepEqual(allowedGroundModes({ friendly: false, enemy: false }), ['none']);
    assert.deepEqual(effectiveGroundPolicy('all', { friendly: true, enemy: false }), {
      friendly: true,
      enemy: false,
    });
    assert.deepEqual(effectiveGroundPolicy('enemy', { friendly: true, enemy: false }), {
      friendly: false,
      enemy: false,
    });
    assert.deepEqual(effectiveGroundPolicy('garbage', { friendly: false, enemy: true }), {
      friendly: false,
      enemy: true,
    });
  });
  test('client clamp: stored all -> max allowed; stored side removed -> none', () => {
    assert.equal(clampGroundMode('all', ['friendly', 'none']), 'friendly');
    assert.equal(clampGroundMode('friendly', ['enemy', 'none']), 'none');
    assert.equal(clampGroundMode(undefined, ['enemy', 'none']), 'enemy');
    assert.equal(clampGroundMode('none', ['all', 'friendly', 'enemy', 'none']), 'none');
  });
});

describe('ground classification', () => {
  const attrs = (o: Record<string, string>) => new Map(Object.entries(o));
  test('Type token decides ground; Color decides side', () => {
    assert.deepEqual(
      classifyGroundEntity(attrs({ Type: 'Ground+Vehicle', Color: 'Red' })),
      { kind: 'ground', side: 'enemy' }
    );
    assert.deepEqual(
      classifyGroundEntity(attrs({ Type: 'Ground+AntiAircraft', Color: 'Blue' })),
      { kind: 'ground', side: 'friendly' }
    );
    assert.deepEqual(classifyGroundEntity(attrs({ Type: 'Air+FixedWing' })), { kind: 'other' });
    assert.deepEqual(classifyGroundEntity(attrs({ Type: 'Sea+Watercraft' })), { kind: 'other' });
    assert.deepEqual(classifyGroundEntity(attrs({ T: '0|0|0' })), { kind: 'unknown' });
  });
  test('Coalition is fallback only; neutral follows stricter side', () => {
    assert.deepEqual(
      classifyGroundEntity(attrs({ Type: 'Ground', Coalition: 'Enemies' })),
      { kind: 'ground', side: 'enemy' }
    );
    const neutral = classifyGroundEntity(attrs({ Type: 'Ground', Color: 'Green' }));
    assert.equal(groundClassificationAllowed(neutral, { friendly: true, enemy: false }), false);
    assert.equal(groundClassificationAllowed(neutral, { friendly: true, enemy: true }), true);
    assert.equal(
      groundClassificationAllowed({ kind: 'unknown' }, { friendly: true, enemy: true }),
      false
    );
  });
});

describe('GroundVisibilityFilter state machine', () => {
  test('withholds unknown, suppresses hidden removals, handles reclassification', () => {
    const snapshot = new AcmiSnapshot();
    const filter = new GroundVisibilityFilter({ friendly: true, enemy: false });
    const feed = (chunk: string) => {
      snapshot.feed(chunk);
      return filter.filterChunk(chunk, snapshot);
    };
    // Position before Type: withheld entirely.
    assert.equal(feed('a1,T=0|0|0\n'), '');
    // Classified enemy ground: still withheld; removal suppressed.
    assert.equal(feed('a1,Type=Ground+Vehicle,Color=Red,Name=SecretSam\n'), '');
    assert.equal(feed('-a1\n'), '');
    // Friendly ground appears with full state.
    const friendly = feed('b2,T=0.1|0.1|10,Type=Ground,Color=Blue,Name=FriendlyEwr\n');
    assert.match(friendly, /b2,.*FriendlyEwr/);
    // Reclassified to enemy: removal sent, subsequent deltas suppressed.
    assert.equal(feed('b2,Color=Red\n'), '-b2\n');
    assert.equal(feed('b2,T=0.2|0.2|10\n'), '');
    // Reclassified back: full state resent.
    assert.match(feed('b2,Color=Blue\n'), /b2,.*FriendlyEwr/);
    // Air unaffected; Event fields stripped.
    const air = feed('c3,T=0|0|3000,Type=Air+FixedWing,Color=Red,Event=Destroyed|a1\n');
    assert.match(air, /c3,/);
    assert.doesNotMatch(air, /Event=/);
    // Global event referencing hidden entity stripped.
    assert.equal(feed('0,Event=Destroyed|a1|b2\n'), '');
  });

  test('snapshot seeding filters and seeds sent-set', () => {
    const snapshot = new AcmiSnapshot();
    snapshot.feed(
      'FileType=text/acmi/tacview\nFileVersion=2.2\n#10\n' +
        'a1,T=0|0|0,Type=Ground,Color=Red,Name=Hidden\n' +
        'b2,T=0|0|0,Type=Ground,Color=Blue,Name=Shown\n' +
        'c3,T=0|0|3000,Type=Air+FixedWing,Color=Red,Name=Bandit\n'
    );
    const filter = new GroundVisibilityFilter({ friendly: true, enemy: false });
    const text = filter.seedFromSnapshot(snapshot);
    assert.doesNotMatch(text, /Hidden/);
    assert.match(text, /Shown/);
    assert.match(text, /Bandit/);
    // Removal of hidden entity suppressed; shown entity removal passes.
    snapshot.feed('-a1\n-b2\n');
    assert.equal(filter.filterChunk('-a1\n-b2\n', snapshot), '-b2\n');
  });
});

/**
 * Integration: fake upstream, real relay. Two configured servers share the
 * fake endpoint: one unrestricted, one with enemy ground denied. Viewers:
 * unrestricted-all and friendly-only on the SAME hub (one upstream), plus
 * a viewer requesting 'all' on the restricted server (must be clamped).
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(repoRoot, 'config', 'groundvis-test.local.json');

let upstream: net.Server;
let upstreamConnections = 0;
const upstreamSockets = new Set<net.Socket>();
let relay: ChildProcess;
let relayPort = 0;

const INITIAL =
  'XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nFileType=text/acmi/tacview\nFileVersion=2.2\n' +
  '0,ReferenceLongitude=41,ReferenceLatitude=42,ReferenceTime=2026-12-07T14:00:00Z\n' +
  '#100\n' +
  'aa,Name=Viper,Type=Air+FixedWing,Color=Blue,T=0.1|0.2|3000\n' +
  'bb,Name=EnemySam,Type=Ground+AntiAircraft,Color=Red,T=0.3|0.4|100\n' +
  'cc,Name=FriendlyEwr,Type=Ground,Color=Blue,T=0.5|0.6|100\n' +
  'dd,Name=NeutralTruck,Type=Ground,Color=Green,T=0.7|0.8|100\n';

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

async function openViewer(
  serverId: string,
  clientId: string,
  groundUnits?: string
): Promise<Viewer> {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ serverId, clientId, ...(groundUnits ? { groundUnits } : {}) }),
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
  return { text: () => collected, close: () => controller.abort() };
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
  const upstreamPort = (upstream.address() as net.AddressInfo).port;

  fs.writeFileSync(
    configPath,
    JSON.stringify({
      whitelist: { mode: 'open', allowedHosts: [], allowedPorts: [upstreamPort], allowPrivate: true },
      servers: [
        {
          id: 'open',
          name: 'Open Fake',
          kind: 'TACVIEW_ACMI',
          host: '127.0.0.1',
          port: upstreamPort,
          theaterId: 'caucasus',
        },
        {
          id: 'restricted',
          name: 'Restricted Fake',
          kind: 'TACVIEW_ACMI',
          host: '127.0.0.1',
          port: upstreamPort,
          theaterId: 'caucasus',
          groundUnits: { friendly: true, enemy: false },
        },
      ],
    })
  );

  relayPort = 21000 + Math.floor(Math.random() * 2000);
  relay = spawn(process.execPath, ['server.ts'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(relayPort),
      TACVIEW_CONFIG_PATH: 'config/groundvis-test.local.json',
      UPSTREAM_IDLE_GRACE_MS: '150',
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

describe('server-enforced ground visibility (integration)', () => {
  test('restricted viewer never sees enemy/neutral ground; unrestricted does; one upstream per server', async () => {
    const all = await openViewer('open', 'viewer-all-1', 'all');
    const friendly = await openViewer('open', 'viewer-friendly-1', 'friendly');
    const clamped = await openViewer('restricted', 'viewer-clamped-1', 'all');
    try {
      await waitFor(
        () =>
          all.text().includes('EnemySam') &&
          friendly.text().includes('FriendlyEwr') &&
          clamped.text().includes('FriendlyEwr')
      );
      // Snapshot filtering.
      assert.match(all.text(), /NeutralTruck/);
      assert.doesNotMatch(friendly.text(), /EnemySam|NeutralTruck/);
      assert.doesNotMatch(clamped.text(), /EnemySam|NeutralTruck/);
      assert.match(friendly.text(), /Viper/);
      // One upstream for 'open' (two viewers) + one for 'restricted'.
      assert.equal(upstreamConnections, 2);

      // Live deltas: late Type arrival, hidden removal, reclassification.
      for (const socket of upstreamSockets) {
        socket.write(
          '#101\n' +
            'ee,T=0.9|0.9|50\n' + // unknown yet: withheld from restricted
            'ee,Type=Ground,Color=Red,Name=LateEnemy\n' +
            '-bb\n' + // hidden removal: suppressed for restricted
            'cc,Color=Red\n' + // friendly -> enemy: removal for restricted
            'aa,T=0.2|0.3|3100\n'
        );
      }
      await waitFor(() => all.text().includes('LateEnemy') && friendly.text().includes('-cc'));
      assert.doesNotMatch(friendly.text(), /LateEnemy|EnemySam|NeutralTruck/);
      assert.doesNotMatch(friendly.text(), /-bb/);
      assert.doesNotMatch(clamped.text(), /LateEnemy|EnemySam|NeutralTruck/);
      assert.match(all.text(), /-bb/);
      assert.equal(upstreamConnections, 2);
    } finally {
      all.close();
      friendly.close();
      clamped.close();
    }
  });

  test('roster exposes policy and allowed modes, still redacted', async () => {
    const res = await fetch(`http://127.0.0.1:${relayPort}/api/tacview/servers`);
    const body = (await res.json()) as {
      servers: Record<string, unknown>[];
    };
    const restricted = body.servers.find((s) => s.id === 'restricted')!;
    assert.deepEqual(restricted.groundUnits, { friendly: true, enemy: false });
    assert.deepEqual(restricted.allowedGroundModes, ['friendly', 'none']);
    assert.equal('host' in restricted, false);
    assert.equal('port' in restricted, false);
    const open = body.servers.find((s) => s.id === 'open')!;
    assert.deepEqual(open.allowedGroundModes, ['all', 'friendly', 'enemy', 'none']);
  });
});
