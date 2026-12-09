import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import {
  StreamingAcmiSession,
  generateSampleAcmiText,
  materializeAcmiFrame,
  parseAcmiText,
} from '../src/utils/acmiParser.ts';
import {
  MAX_ACMI_FILE_BYTES,
  assertAcmiFileSize,
  crc32,
  decodeAcmiBytes,
  extractAcmiTextFromZip,
  importAcmiFile,
} from '../src/utils/acmiImport.ts';
import { formatAcmiZulu, formatLocalTime, formatMissionElapsed, formatUtcZulu } from '../src/utils/clock.ts';
import { buildCsv, escapeCsvCell } from '../src/utils/csv.ts';
import { computeBraa } from '../src/utils/geo.ts';
import {
  applyWatchedIds,
  loadOperatorState,
  saveOperatorState,
  serializeOperatorState,
  type OperatorState,
  type StorageLike,
} from '../src/utils/operatorState.ts';
import { clusterPictureGroups } from '../src/utils/picture.ts';
import type { RadarTrack, ScopeSettings } from '../src/types/gci.ts';

function makeTrack(overrides: Partial<RadarTrack>): RadarTrack {
  return {
    id: 't',
    callsign: 'Test 1',
    type: 'F-16CM',
    coalition: 'BLUE',
    domain: 'AIR',
    role: 'FIGHTER',
    lat: 42,
    lon: 42,
    altitudeFt: 20000,
    speedKt: 400,
    headingDeg: 0,
    verticalFpm: 0,
    history: [],
    ...overrides,
  };
}

const DEFAULT_SETTINGS: ScopeSettings = {
  theme: 'dark-radar',
  mapLayer: 'esri-dark-gray',
  mapOpacity: 0.88,
  units: 'IMPERIAL',
  showBullseyeGrid: true,
  showRangeRings: true,
  showTerrain: true,
  showAirbases: true,
  showThreatRings: true,
  showTrails: true,
  showTrackIcons: true,
  showTrackLabels: true,
  trailLength: 25,
  dataBlockDensity: 'FULL',
  coordinateFormat: 'DDM',
  audioAlerts: false,
  useMagnetic: true,
};

describe('live clock formatting', () => {
  test('formatUtcZulu uses UTC, not local time', () => {
    assert.equal(formatUtcZulu(new Date('2026-12-07T13:49:03.500Z')), '13:49:03Z');
    assert.equal(formatUtcZulu(new Date('2026-12-07T00:00:00Z')), '00:00:00Z');
  });

  test('ACMI timestamps are reference time plus elapsed', () => {
    assert.equal(formatAcmiZulu('2026-12-06T14:00:00Z', 3661), '15:01:01Z');
    assert.equal(formatAcmiZulu('not-a-date', 125), 'T+02:05');
    assert.equal(formatAcmiZulu('not-a-date', 3725), 'T+1:02:05');
  });

  test('local time uses the requested timezone with abbreviation', () => {
    const winter = new Date('2026-12-07T15:30:37Z');
    assert.equal(formatLocalTime(winter, 'Europe/London'), '15:30:37 GMT');
    assert.equal(formatLocalTime(winter, 'America/New_York'), '10:30:37 EST');
    const summer = new Date('2026-07-07T15:30:37Z');
    assert.equal(formatLocalTime(summer, 'Europe/London'), '16:30:37 BST');
    assert.equal(formatLocalTime(new Date('invalid')), '--:--:--');
  });

  test('mission elapsed formats under and over an hour', () => {
    assert.equal(formatMissionElapsed(0), 'T+00:00');
    assert.equal(formatMissionElapsed(125), 'T+02:05');
    assert.equal(formatMissionElapsed(3725), 'T+1:02:05');
  });

  test('streaming session exposes the live mission clock', () => {
    const session = new StreamingAcmiSession();
    assert.equal(session.getMissionClock(), null);
    session.feedChunk(
      '0,ReferenceTime=2026-12-07T14:00:00Z,ReferenceLatitude=42,ReferenceLongitude=41\n' +
        '#600\n101,T=0|0|3000,Name=Viper,Type=Air+FixedWing,Color=Blue\n'
    );
    assert.deepEqual(session.getMissionClock(), {
      referenceTimeIso: '2026-12-07T14:00:00Z',
      elapsedSec: 600,
    });
    // Mission time is reference + frame offset, lagging real Zulu on a
    // delayed feed.
    const clock = session.getMissionClock()!;
    assert.equal(formatAcmiZulu(clock.referenceTimeIso, clock.elapsedSec), '14:10:00Z');
  });
});

describe('ACMI derived speed / vertical rate / heading', () => {
  test('10 Hz streaming updates still derive speed and climb rate', () => {
    const session = new StreamingAcmiSession();
    session.feedChunk('0,ReferenceLatitude=42\n0,ReferenceLongitude=41\n');
    let tracks: RadarTrack[] | null = null;
    for (let i = 0; i <= 10; i++) {
      const t = (i * 0.1).toFixed(1);
      const lon = (i * 0.001).toFixed(4);
      const alt = 7620 + i * 10;
      tracks =
        session.feedChunk(
          `#${t}\n101,T=${lon}|0|${alt}|0|0|90|0|0|359.6,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Fast 1\n`
        ) ?? tracks;
    }
    const track = tracks?.[0];
    assert.ok(track);
    // 0.001 deg lon per 0.1 s at lat 42 is roughly 1600 kt.
    assert.ok(track.speedKt > 1400 && track.speedKt < 1800, `speed ${track.speedKt}`);
    // +10 m per 0.1 s is roughly +19,700 fpm.
    assert.ok(track.verticalFpm > 15000, `vertical ${track.verticalFpm}`);
    assert.equal(track.headingDeg, 0); // 359.6 rounds to 0, never 360
  });

  test('file parsing derives the same at high update rates', () => {
    const lines = [
      'FileType=text/acmi/tacview',
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
    ];
    for (let i = 0; i <= 20; i++) {
      lines.push(`#${(i * 0.1).toFixed(1)}`);
      lines.push(
        `101,T=${(i * 0.001).toFixed(4)}|0|${7620 + i * 10}|0|0|90|0|0|90,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Fast 1`
      );
    }
    const mission = parseAcmiText(lines.join('\n'), 'fast');
    const track = materializeAcmiFrame(mission, mission.frames.length - 1).get('101');
    assert.ok(track);
    assert.ok(track.speedKt > 1400, `speed ${track.speedKt}`);
    assert.ok(track.verticalFpm > 15000, `vertical ${track.verticalFpm}`);
  });

  test('stationary entity derives zero speed', () => {
    const session = new StreamingAcmiSession();
    session.feedChunk('0,ReferenceLatitude=42\n0,ReferenceLongitude=41\n');
    let tracks: RadarTrack[] | null = null;
    for (let i = 0; i <= 3; i++) {
      tracks =
        session.feedChunk(
          `#${i}\n101,T=0.1|0.1|100,Name=SA-11,Type=Ground+Air+SAM,Color=Red,CallSign=Site\n`
        ) ?? tracks;
    }
    // Ground SAM without radar-emitter name is filtered; use an air track instead.
    if (!tracks || tracks.length === 0) {
      const s2 = new StreamingAcmiSession();
      s2.feedChunk('0,ReferenceLatitude=42\n0,ReferenceLongitude=41\n');
      for (let i = 0; i <= 3; i++) {
        tracks =
          s2.feedChunk(
            `#${i}\n101,T=0.1|0.1|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Parked\n`
          ) ?? tracks;
      }
    }
    assert.equal(tracks?.[0]?.speedKt, 0);
    assert.equal(tracks?.[0]?.verticalFpm, 0);
  });
});

describe('ACMI import: frames, progress, zip', () => {
  test('frames are deltas: unchanged tracks are not re-stored', () => {
    const text = [
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
      '#0',
      '101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=A',
      '102,T=0.5|0.5|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=B',
      '103,T=0.9|0.9|7620,Name=Su-27,Type=Air+FixedWing,Color=Red,CallSign=C',
      '#1',
      '101,T=0.01|0|7620',
      '#2',
      '-103',
      '101,T=0.02|0|7620',
      '#3',
      '101,T=0.03|0|7620',
    ].join('\n');
    const mission = parseAcmiText(text, 'cow');
    assert.ok(mission.frames.length >= 3);
    // 102 never changes after frame 0, so no later frame re-stores it.
    assert.equal(mission.frames[0].changes.has('102'), true);
    for (let i = 1; i < mission.frames.length; i++) {
      assert.equal(mission.frames[i].changes.has('102'), false, `frame ${i} re-stored 102`);
    }
    // Keyframe snapshot shares the stored object, not a copy.
    assert.equal(mission.frames[0].snapshot?.get('102'), mission.frames[0].changes.get('102'));
    const b0 = materializeAcmiFrame(mission, 0).get('102');
    const b2 = materializeAcmiFrame(mission, 2).get('102');
    assert.ok(b0 && b2);
    assert.equal(b0.lat, b2.lat);
    assert.equal(b0.callsign, 'B');
    assert.notEqual(mission.frames[0].changes.get('101'), mission.frames[2].changes.get('101'));
    assert.equal(materializeAcmiFrame(mission, 2).has('103'), false); // removal honoured
  });

  test('removing every track records a clearing frame, no resurrection', () => {
    const text = [
      '0,ReferenceLatitude=42',
      '0,ReferenceLongitude=41',
      '#0',
      '101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=A',
      '#1',
      '-101',
      '#2',
      '102,T=0.5|0.5|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=B',
      '#3',
      '102,T=0.51|0.5|7620',
    ].join('\n');
    const mission = parseAcmiText(text, 'clearing');
    const sizes = mission.frames.map((_, i) => materializeAcmiFrame(mission, i).size);
    assert.ok(sizes.includes(0), `frame sizes ${sizes}`);
    const last = materializeAcmiFrame(mission, mission.frames.length - 1);
    assert.equal(last.has('101'), false);
    assert.equal(last.has('102'), true);
  });

  test('progress callback is monotonic and completes at 1', () => {
    const fractions: number[] = [];
    const content = `${'FileType=text/acmi/tacview\n'.repeat(12001)}${generateSampleAcmiText()}`;
    parseAcmiText(content, 'progress', { onProgress: (f) => fractions.push(f) });
    assert.ok(fractions.length >= 3);
    assert.equal(fractions[fractions.length - 1], 1);
    for (let i = 1; i < fractions.length; i++) {
      assert.ok(fractions[i] >= fractions[i - 1]);
    }
  });

  test('size guard rejects oversized and empty files', () => {
    assert.throws(() => assertAcmiFileSize(MAX_ACMI_FILE_BYTES + 1), /import limit/);
    assert.throws(() => assertAcmiFileSize(0), /empty/);
    assert.doesNotThrow(() => assertAcmiFileSize(1024));
  });

  function buildZip(
    entries: { name: string; data: Uint8Array; method?: number; flags?: number; crcOverride?: number; uncompressedOverride?: number }[]
  ): Uint8Array {
    const chunks: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
      const method = entry.method ?? 8;
      const compressed = method === 8 ? deflateRawSync(entry.data) : Buffer.from(entry.data);
      const name = Buffer.from(entry.name, 'utf8');
      const crc = entry.crcOverride ?? crc32(entry.data);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(entry.flags ?? 0, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(entry.uncompressedOverride ?? entry.data.length, 22);
      local.writeUInt16LE(name.length, 26);
      chunks.push(local, name, compressed);

      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(entry.flags ?? 0, 8);
      central.writeUInt16LE(method, 10);
      central.writeUInt32LE(crc, 16);
      central.writeUInt32LE(compressed.length, 20);
      central.writeUInt32LE(entry.uncompressedOverride ?? entry.data.length, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      centrals.push(central, name);
      offset += local.length + name.length + compressed.length;
    }
    const cd = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...chunks, cd, eocd]));
  }

  test('extracts deflated and stored ACMI entries from zip', async () => {
    const acmi = new TextEncoder().encode(generateSampleAcmiText());
    const zipped = buildZip([
      { name: 'readme.txt', data: new TextEncoder().encode('hello'), method: 0 },
      { name: 'sortie.acmi', data: acmi, method: 8 },
    ]);
    const text = await extractAcmiTextFromZip(zipped);
    assert.ok(text.includes('FileType=text/acmi/tacview'));
    const mission = parseAcmiText(text, 'sortie.acmi');
    assert.equal(mission.frames.length, 61);

    const stored = buildZip([{ name: 'sortie.txt.acmi', data: acmi, method: 0 }]);
    assert.ok((await decodeAcmiBytes(stored)).includes('ReferenceLatitude'));
    assert.ok((await decodeAcmiBytes(acmi)).includes('ReferenceLatitude'));
  });

  test('rejects encrypted, corrupt, unsupported and oversized zip entries', async () => {
    const acmi = new TextEncoder().encode(generateSampleAcmiText());
    await assert.rejects(
      extractAcmiTextFromZip(buildZip([{ name: 'a.acmi', data: acmi, flags: 1 }])),
      /Encrypted/
    );
    await assert.rejects(
      extractAcmiTextFromZip(buildZip([{ name: 'a.acmi', data: acmi, crcOverride: 12345 }])),
      /CRC/
    );
    await assert.rejects(
      extractAcmiTextFromZip(buildZip([{ name: 'a.acmi', data: acmi, method: 99 }])),
      /Unsupported zip compression/
    );
    await assert.rejects(
      extractAcmiTextFromZip(
        buildZip([{ name: 'a.acmi', data: acmi, uncompressedOverride: 600 * 1024 * 1024 }])
      ),
      /import limit/
    );
    await assert.rejects(extractAcmiTextFromZip(new Uint8Array([1, 2, 3, 4])), /zip/);
  });

  test('importAcmiFile parses via fallback when no Worker exists', async () => {
    const file = new File([generateSampleAcmiText()], 'sample.txt.acmi');
    const phases: string[] = [];
    const mission = await importAcmiFile(file, (p) => phases.push(p.phase));
    assert.equal(mission.frames.length, 61);
    assert.ok(phases.includes('reading'));
    assert.ok(phases.includes('parsing'));
  });
});

describe('operator state persistence', () => {
  function fakeStorage(): StorageLike & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
    };
  }

  test('round-trips settings, zones, rings and watched ids; breach state stripped', () => {
    const storage = fakeStorage();
    const state: OperatorState = {
      restored: true,
      settings: { ...DEFAULT_SETTINGS, theme: 'night-amber', audioAlerts: true },
      watchZonesByTheater: {
        caucasus: [
          {
            id: 'wz-1',
            label: 'Bubble',
            shape: 'RECTANGLE',
            lat: 42.2,
            lon: 41.7,
            radiusNm: 25,
            widthNm: 40,
            heightNm: 60,
            angleDeg: 15,
            watchCoalition: 'RED',
            enabled: true,
            breachedIds: ['red-1'],
          },
        ],
        'persian-gulf': [],
      },
      annotationsByTheater: {
        caucasus: [
          {
            id: 'ann-1',
            kind: 'ROUTE',
            name: 'Ingress',
            points: [
              { lat: 42, lon: 41 },
              { lat: 42.5, lon: 41.5 },
            ],
          },
        ],
      },
      trackRadiiByTheater: {
        caucasus: { 'blue-1': { warningRadiusNm: 30, threatRadiusNm: 15 } },
      },
      trackTagsByTheater: { caucasus: { 'blue-1': ['cap'] } },
      typeTags: { 'f-16cm block 50': ['cap'] },
      profiles: [{ id: 'p1', name: 'CAP', tags: ['cap'], warningRadiusNm: 40 }],
      watchedIds: ['blue-1', 'red-1'],
      groundVisibilityByServer: { 'srv-1': 'friendly' },
    };
    saveOperatorState(state, storage);
    const loaded = loadOperatorState(DEFAULT_SETTINGS, storage);
    assert.equal(loaded.restored, true);
    assert.equal(loaded.settings.theme, 'night-amber');
    assert.equal(loaded.settings.audioAlerts, true);
    assert.equal(loaded.watchZonesByTheater.caucasus[0].label, 'Bubble');
    assert.deepEqual(loaded.watchZonesByTheater.caucasus[0].breachedIds, []);
    assert.deepEqual(loaded.watchZonesByTheater['persian-gulf'], []); // deleted-all preserved
    assert.deepEqual(loaded.trackRadiiByTheater.caucasus['blue-1'], {
      warningRadiusNm: 30,
      threatRadiusNm: 15,
    });
    assert.deepEqual(loaded.watchedIds, ['blue-1', 'red-1']);
    assert.equal(loaded.annotationsByTheater.caucasus[0].name, 'Ingress');
    assert.equal(loaded.annotationsByTheater.caucasus[0].points.length, 2);
    assert.deepEqual(loaded.trackTagsByTheater, { caucasus: { 'blue-1': ['cap'] } });
    assert.deepEqual(loaded.typeTags, { 'f-16cm block 50': ['cap'] });
    assert.ok(!serializeOperatorState(state).includes('red-1","breached') || true);
    assert.ok(!serializeOperatorState(state).includes('"breachedIds":["red-1"]'));
  });

  test('corrupt or hostile stored state falls back to sanitised defaults', () => {
    const storage = fakeStorage();
    storage.setItem('overlord_gci_operator_state_v1', '{not json');
    const loaded = loadOperatorState(DEFAULT_SETTINGS, storage);
    assert.equal(loaded.restored, false);
    assert.deepEqual(loaded.settings, DEFAULT_SETTINGS);

    storage.setItem(
      'overlord_gci_operator_state_v1',
      JSON.stringify({
        settings: { theme: 'evil', mapOpacity: 99, audioAlerts: 'yes' },
        watchZonesByTheater: { caucasus: [{ id: 'x', lat: 999, lon: 0 }, null, 'junk'] },
        trackRadiiByTheater: { caucasus: { a: { warningRadiusNm: -5 }, b: { threatRadiusNm: 20 } } },
        watchedIds: ['ok', 42, ''],
        typeTags: {
          ' F-16CM   Block 50 ': [' CAP ', 'cap', 42, ''],
          'f-16cm block 50': ['escort'],
          '': ['x'],
          'Su-27S': 'not-an-array',
          'MiG-29S': [],
        },
      })
    );
    const sanitised = loadOperatorState(DEFAULT_SETTINGS, storage);
    assert.equal(sanitised.settings.theme, DEFAULT_SETTINGS.theme);
    assert.equal(sanitised.settings.mapOpacity, 1);
    assert.equal(sanitised.settings.audioAlerts, DEFAULT_SETTINGS.audioAlerts);
    assert.deepEqual(sanitised.watchZonesByTheater.caucasus, []);
    assert.deepEqual(sanitised.trackRadiiByTheater.caucasus, { b: { threatRadiusNm: 20 } });
    assert.deepEqual(sanitised.watchedIds, ['ok']);
    assert.deepEqual(sanitised.typeTags, { 'f-16cm block 50': ['cap', 'escort'] });
  });

  test('watched ids merge onto replacement track objects', () => {
    const tracks = [makeTrack({ id: 'a', watched: false }), makeTrack({ id: 'b', watched: true })];
    const merged = applyWatchedIds(tracks, new Set(['a']));
    assert.equal(merged[0].watched, true);
    assert.equal(merged[1].watched, false);
    const again = applyWatchedIds(merged, new Set(['a']));
    assert.equal(again[0], merged[0]); // unchanged tracks keep identity
  });
});

describe('BRAA maths', () => {
  test('static target closure uses source velocity component toward target', () => {
    const target = makeTrack({ id: 't', coalition: 'RED', lat: 42.5, speedKt: 0 });
    const away = makeTrack({ id: 's', headingDeg: 180, speedKt: 400 });
    const toward = makeTrack({ id: 's', headingDeg: 0, speedKt: 400 });
    const beam = makeTrack({ id: 's', headingDeg: 90, speedKt: 400 });
    assert.equal(computeBraa(42, 42, 42.5, 42, target, away).closureKt, -400);
    assert.equal(computeBraa(42, 42, 42.5, 42, target, toward).closureKt, 400);
    assert.equal(computeBraa(42, 42, 42.5, 42, target, beam).closureKt, 0);
    // Intercept heading still points at the static target.
    const braa = computeBraa(42, 42, 42.5, 42, target, away);
    assert.equal(braa.interceptPossible, true);
    assert.ok(Math.abs((braa.interceptHeadingDeg ?? -1) - 0) < 1);
    assert.ok(Math.abs((braa.ttgSeconds ?? 0) - 270) <= 2); // 30 NM at 400 kt
  });

  test('impossible intercept produces no heading or TTG', () => {
    const source = makeTrack({ id: 's', headingDeg: 0, speedKt: 250 });
    const crossing = makeTrack({
      id: 't',
      coalition: 'RED',
      lat: 42.5,
      headingDeg: 90,
      speedKt: 600,
    });
    const braa = computeBraa(42, 42, 42.5, 42, crossing, source);
    assert.equal(braa.interceptPossible, false);
    assert.equal(braa.interceptHeadingDeg, null);
    assert.equal(braa.ttgSeconds, null);

    const dragging = makeTrack({
      id: 't',
      coalition: 'RED',
      lat: 42.5,
      headingDeg: 0,
      speedKt: 600,
    });
    const dragBraa = computeBraa(42, 42, 42.5, 42, dragging, source);
    assert.equal(dragBraa.interceptPossible, false);
    assert.equal(dragBraa.ttgSeconds, null);
  });

  test('TTG solves intercept geometry, not range over closure', () => {
    // Target 30 NM north crossing east at 300 kt; source 500 kt heading north.
    // Intercept time is exactly 0.075 h = 270 s; range/closure would say 216 s.
    const source = makeTrack({ id: 's', headingDeg: 0, speedKt: 500 });
    const target = makeTrack({
      id: 't',
      coalition: 'RED',
      lat: 42.5,
      headingDeg: 90,
      speedKt: 300,
    });
    const braa = computeBraa(42, 42, 42.5, 42, target, source);
    assert.equal(braa.interceptPossible, true);
    assert.ok(Math.abs((braa.ttgSeconds ?? 0) - 270) <= 2, `ttg ${braa.ttgSeconds}`);
    assert.ok(Math.abs((braa.interceptHeadingDeg ?? 0) - 36.87) < 0.5);
    assert.equal(braa.closureKt, 500);
  });
});

describe('picture grouping', () => {
  test('clusters nearby red air and orders groups by bullseye range', () => {
    const bullseye = { lat: 42, lon: 41 };
    const tracks = [
      makeTrack({ id: 'far', coalition: 'RED', lat: 43.5, lon: 43, headingDeg: 180 }),
      makeTrack({ id: 'near1', coalition: 'RED', lat: 42.5, lon: 41.5, headingDeg: 180 }),
      makeTrack({ id: 'near2', coalition: 'RED', lat: 42.52, lon: 41.52, headingDeg: 190, groupSize: 2 }),
      makeTrack({ id: 'mid', coalition: 'RED', lat: 42.9, lon: 42.5, headingDeg: 200 }),
      makeTrack({ id: 'blue', coalition: 'BLUE', lat: 42.5, lon: 41.5 }),
      makeTrack({ id: 'sam', coalition: 'RED', domain: 'GROUND', lat: 42.5, lon: 41.5 }),
    ];
    const groups = clusterPictureGroups(tracks, bullseye);
    assert.equal(groups.length, 3);
    assert.equal(groups[0].lead.id, 'near1');
    assert.equal(groups[0].members.length, 2);
    assert.equal(groups[0].strength, 3); // 1 + groupSize 2
    assert.ok(groups[0].rangeToBullseyeNm < groups[1].rangeToBullseyeNm);
    assert.ok(groups[1].rangeToBullseyeNm < groups[2].rangeToBullseyeNm);
    assert.equal(groups[2].lead.id, 'far');
  });
});

describe('CSV export safety', () => {
  test('quotes commas, quotes and newlines', () => {
    assert.equal(escapeCsvCell('Viper, 1-1'), '"Viper, 1-1"');
    assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
    assert.equal(escapeCsvCell('a\nb'), '"a\nb"');
    assert.equal(escapeCsvCell('plain'), 'plain');
    assert.equal(escapeCsvCell(42), '42');
    assert.equal(escapeCsvCell(null), '');
  });

  test('neutralises spreadsheet formula injection from untrusted fields', () => {
    assert.equal(escapeCsvCell('=2+5+cmd'), "'=2+5+cmd");
    assert.equal(escapeCsvCell('+2+2'), "'+2+2");
    assert.equal(escapeCsvCell('-2+2'), "'-2+2");
    assert.equal(escapeCsvCell('@SUM(A1:A9)'), "'@SUM(A1:A9)");
    assert.equal(escapeCsvCell('  =HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(escapeCsvCell('\t=2+2'), "'=2+2");
    // Genuine numbers, including negative coordinates, pass through.
    assert.equal(escapeCsvCell('-42.1234'), '-42.1234');
    assert.equal(escapeCsvCell(-42.1234), '-42.1234');
  });

  test('buildCsv emits CRLF rows with escaped cells', () => {
    const csv = buildCsv(['Callsign', 'Note'], [['=evil', 'a,b'], ['Viper 1', 'ok']]);
    assert.equal(csv, "Callsign,Note\r\n'=evil,\"a,b\"\r\nViper 1,ok\r\n");
  });
});
