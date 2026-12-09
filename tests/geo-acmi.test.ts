import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  MAX_ACMI_LINE_CHARS,
  StreamingAcmiSession,
  generateSampleAcmiText,
  materializeAcmiFrame,
  parseAcmiText,
} from '../src/utils/acmiParser.ts';
import { bearingDeg, computeBraa, distanceNm, isPointInWatchZone } from '../src/utils/geo.ts';
import type { RadarTrack, WatchZone } from '../src/types/gci.ts';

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

describe('geo maths', () => {
  test('distance and bearing sanity', () => {
    assert.ok(Math.abs(distanceNm(42, 42, 43, 42) - 60) < 0.5);
    assert.ok(Math.abs(bearingDeg(42, 42, 43, 42)) < 1);
    assert.ok(Math.abs(bearingDeg(42, 42, 42, 43) - 90) < 1);
  });

  test('head-on BRAA closure is the sum of speeds', () => {
    const source = makeTrack({ id: 's', headingDeg: 0, speedKt: 400 });
    const target = makeTrack({
      id: 't',
      coalition: 'RED',
      lat: 42.5,
      headingDeg: 180,
      speedKt: 400,
    });
    const braa = computeBraa(42, 42, 42.5, 42, target, source);
    assert.equal(braa.closureKt, 800);
    assert.equal(braa.aspectLabel, 'HOT');
    assert.ok(Math.abs(braa.rangeNm - 30) < 0.5);
  });

  test('rectangle watch zone contains by width/height, not radius', () => {
    const zone: WatchZone = {
      id: 'w',
      label: 'W',
      shape: 'RECTANGLE',
      lat: 42,
      lon: 42,
      radiusNm: 25,
      widthNm: 20,
      heightNm: 40,
      angleDeg: 0,
      watchCoalition: 'RED',
      enabled: true,
      breachedIds: [],
    };
    assert.equal(isPointInWatchZone(zone, 42.25, 42), true); // ~15 NM north, inside height
    assert.equal(isPointInWatchZone(zone, 42, 42.337), false); // ~15 NM east, outside width
  });
});

describe('ACMI parsing', () => {
  test('sample recording parses to frames with tracks', () => {
    const mission = parseAcmiText(generateSampleAcmiText(), 'sample');
    assert.equal(mission.frames.length, 61);
    assert.equal(mission.durationSec, 120);
    assert.equal(materializeAcmiFrame(mission, mission.frames.length - 1).size, 6);
  });

  test('streaming session tolerates chunks split mid-line', () => {
    const session = new StreamingAcmiSession();
    session.feedChunk('FileType=text/acmi/tacview\n0,ReferenceLatitude=42\n0,ReferenceLong');
    session.feedChunk('itude=41\n#0\n101,T=0|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Viper 1\n');
    const tracks = session.feedChunk(
      '#1\n101,T=0.01|0|7620,Name=F-16CM,Type=Air+FixedWing,Color=Blue,CallSign=Viper 1\n'
    );
    assert.equal(tracks?.length, 1);
    assert.equal(tracks?.[0]?.callsign, 'Viper 1');
    assert.ok((tracks?.[0]?.speedKt ?? 0) > 0);
  });

  test('streaming session rejects oversized lines instead of buffering forever', () => {
    const session = new StreamingAcmiSession();
    assert.throws(
      () => session.feedChunk('x'.repeat(MAX_ACMI_LINE_CHARS + 1)),
      /oversized line/
    );
  });
});
