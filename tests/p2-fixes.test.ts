import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  destinationPoint,
  distanceNm,
  formatCoords,
  normalizeLongitude,
} from '../src/utils/geo.ts';
import {
  MAX_SCALE_NM,
  MIN_SCALE_NM,
  chooseScaleBar,
  clampScaleNm,
  gridStepDeg,
  ringStepNm,
  computeTrackAlerts,
  declutterLabels,
  elapsedStepSec,
  geodesicRingPoints,
  nearestTrack,
  shouldRetryTile,
  spokeScreenAngleRad,
  tileRetryDelayMs,
  trackLabelPriority,
} from '../src/utils/scopePerf.ts';
import {
  loadScratchPad,
  saveScratchPad,
  sanitizeScratchPad,
  MAX_SCRATCH_PAD_CHARS,
} from '../src/utils/scratchPad.ts';
import {
  formatCoordinates,
  formatDDM,
  formatDMS,
  formatMGRS,
} from '../src/utils/coords.ts';
import { sanitizeSettings } from '../src/utils/operatorState.ts';
import { THEATERS } from '../src/data/theaters/index.ts';
import {
  addTagsToTagMap,
  commonTags,
  effectiveRadii,
  effectiveTags,
  matchesTagSearch,
  normalizeTags,
  normalizeTypeKey,
  profileRadiiForTags,
  removeTagsFromTagMap,
  tagSearchQuery,
  typeTagsFor,
} from '../src/utils/profiles.ts';
import type { RadarTrack } from '../src/types/gci.ts';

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

// Deterministic pseudo-random generator for equivalence checks.
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe('coordinate formatting fixes', () => {
  test('formatCoords carries rounded minutes into degrees', () => {
    assert.equal(formatCoords(41.9999999, 41.9999999), "N42°00.00' E042°00.00'");
    assert.equal(formatCoords(-0.5, -0.25), "S00°30.00' W000°15.00'");
    assert.equal(formatCoords(42.32, 41.72), "N42°19.20' E041°43.20'");
  });

  test('destinationPoint normalises longitude across the antimeridian', () => {
    const dest = destinationPoint(0, 179.9, 90, 30);
    assert.ok(dest.lon < -179 && dest.lon >= -180, `lon ${dest.lon}`);
    assert.ok(Math.abs(normalizeLongitude(180.4) - -179.6) < 1e-9);
    assert.equal(normalizeLongitude(-540), -180);
    assert.ok(Math.abs(normalizeLongitude(41.72) - 41.72) < 1e-9);
  });
});

describe('chooseScaleBar', () => {
  test('label always matches true pixel width, even at high zoom', () => {
    // 20 NM across a 960px screen: 48 px/NM. Old code clamped a 10 NM bar
    // (480px) to 120px while still labelling it 10 NM.
    const bar = chooseScaleBar(48, 'IMPERIAL');
    assert.ok(bar.widthPx <= 120);
    assert.equal(bar.widthPx, Math.round(bar.distanceNm * 48));
    assert.equal(bar.label, `${bar.distanceNm} NM`);
  });

  test('stays truthful at airfield zoom (4 NM across ~1200px)', () => {
    const bar = chooseScaleBar(300, 'IMPERIAL'); // 300 px/NM
    assert.ok(bar.widthPx <= 120);
    assert.equal(bar.widthPx, Math.round(bar.distanceNm * 300));
    assert.ok(bar.distanceNm <= 0.5);
    const metric = chooseScaleBar(300, 'METRIC');
    assert.equal(metric.label, '0.46 km'); // 0.25 NM, not rounded to 0.5
  });

  test('picks round distances across zoom levels and units', () => {
    assert.equal(chooseScaleBar(2, 'IMPERIAL').distanceNm, 50); // 100px
    assert.equal(chooseScaleBar(0.5, 'IMPERIAL').distanceNm, 200); // 100px
    const metric = chooseScaleBar(2, 'METRIC');
    assert.equal(metric.label, '92.6 km');
    assert.equal(metric.widthPx, 100);
  });
});

describe('declutterLabels', () => {
  test('highest priority wins overlaps; others are dropped', () => {
    const placed = declutterLabels(
      [
        { id: 'low', x: 100, y: 100, width: 80, height: 30, priority: 10 },
        { id: 'high', x: 110, y: 105, width: 80, height: 30, priority: 90 },
        { id: 'far', x: 400, y: 300, width: 80, height: 30, priority: 10 },
      ],
      800,
      600
    );
    assert.deepEqual(
      placed.map((p) => p.id).sort(),
      ['far', 'high']
    );
  });

  test('labels are clamped inside the viewport', () => {
    const [placed] = declutterLabels(
      [{ id: 'edge', x: 780, y: 590, width: 80, height: 30, priority: 1 }],
      800,
      600
    );
    assert.ok(placed.placedX + placed.width <= 800);
    assert.ok(placed.placedY + placed.height <= 600);
    assert.ok(placed.placedX >= 0 && placed.placedY >= 0);
  });

  test('track priority: selected > watched hostile > hostile > friendly > ground', () => {
    const red = makeTrack({ coalition: 'RED' });
    const blue = makeTrack({ coalition: 'BLUE' });
    const ground = makeTrack({ coalition: 'RED', domain: 'GROUND' });
    assert.ok(trackLabelPriority(red, true, false) > trackLabelPriority({ ...red, watched: true }, false, false));
    assert.ok(trackLabelPriority({ ...red, watched: true }, false, false) > trackLabelPriority(red, false, false));
    assert.ok(trackLabelPriority(red, false, false) > trackLabelPriority(blue, false, false));
    assert.ok(trackLabelPriority(blue, false, false) > trackLabelPriority(ground, false, false));
  });
});

describe('geodesic rings and spokes', () => {
  test('every ring point is the ring radius from the centre', () => {
    const points = geodesicRingPoints(42, 42, 50, 36);
    assert.equal(points.length, 37);
    for (const pt of points) {
      assert.ok(Math.abs(distanceNm(42, 42, pt.lat, pt.lon) - 50) < 0.01);
    }
    // North point is ~50/60 degree of latitude above centre; east point
    // spans more longitude degrees (Mercator scale change the old
    // screen-space circle ignored).
    const north = points[0];
    const east = points[9];
    assert.ok(Math.abs(north.lat - 42 - 50 / 60) < 0.02);
    assert.ok(east.lon - 42 > 50 / 60);
  });

  test('MAG spokes rotate by magnetic variation, TRUE spokes do not', () => {
    const trueAngle = spokeScreenAngleRad(0, false, 6);
    const magAngle = spokeScreenAngleRad(0, true, 6);
    assert.ok(Math.abs(trueAngle - -Math.PI / 2) < 1e-9);
    assert.ok(Math.abs(magAngle - trueAngle - (6 * Math.PI) / 180) < 1e-9);
  });
});

describe('tile retry policy', () => {
  test('backoff doubles, caps at 30s, and stops after max retries', () => {
    assert.equal(tileRetryDelayMs(0), 1000);
    assert.equal(tileRetryDelayMs(1), 2000);
    assert.equal(tileRetryDelayMs(10), 30000);
    assert.equal(shouldRetryTile('error', 0, 0, 999), false);
    assert.equal(shouldRetryTile('error', 0, 0, 1000), true);
    assert.equal(shouldRetryTile('error', 0, 5, 10_000_000), false);
    assert.equal(shouldRetryTile('loaded', 0, 0, 10_000_000), false);
    assert.equal(shouldRetryTile('loading', undefined, 0, 10_000_000), false);
  });
});

describe('elapsedStepSec', () => {
  test('measures real elapsed time and clamps background-tab gaps', () => {
    assert.equal(elapsedStepSec(1000, 1250), 0.25);
    assert.equal(elapsedStepSec(1000, 1600), 0.6); // throttled interval
    assert.equal(elapsedStepSec(1000, 61_000), 1); // clamped
    assert.equal(elapsedStepSec(1000, 900), 0); // never negative
    assert.equal(elapsedStepSec(Number.NaN, 1000), 0);
  });
});

describe('proximity pre-filter equivalence', () => {
  test('computeTrackAlerts matches brute force on a generated picture', () => {
    const rand = seededRandom(42);
    const tracks: RadarTrack[] = [];
    for (let i = 0; i < 120; i++) {
      tracks.push(
        makeTrack({
          id: `t${i}`,
          callsign: `T${i}`,
          coalition: i % 3 === 0 ? 'RED' : i % 3 === 1 ? 'BLUE' : 'NEUTRAL',
          lat: 40 + rand() * 5,
          lon: 40 + rand() * 5,
          speedKt: 100 + rand() * 500,
          warningRadiusNm: i % 4 === 0 ? 30 : undefined,
          threatRadiusNm: i % 4 === 0 ? 15 : undefined,
        })
      );
    }

    const fast = computeTrackAlerts(tracks, true, 6);

    // Brute-force reference: exact maths for every pair, no pre-filter.
    const bruteIds: string[] = [];
    for (const guarded of tracks) {
      const wr = guarded.warningRadiusNm ?? 0;
      const tr = guarded.threatRadiusNm ?? 0;
      if (wr <= 0 && tr <= 0) continue;
      for (const other of tracks) {
        if (other.id === guarded.id || other.domain !== 'AIR' || other.speedKt < 25) continue;
        if (other.coalition === 'NEUTRAL' || other.coalition === guarded.coalition) continue;
        const range = distanceNm(guarded.lat, guarded.lon, other.lat, other.lon);
        if (tr > 0 && range <= tr) bruteIds.push(`tr:${guarded.id}:${other.id}`);
        else if (wr > 0 && range <= wr) bruteIds.push(`wr:${guarded.id}:${other.id}`);
      }
    }
    assert.deepEqual(
      fast.map((a) => a.id).sort(),
      bruteIds.sort()
    );
    assert.ok(fast.length > 0, 'generated picture should produce alerts');
  });

  test('nearestTrack matches brute force', () => {
    const rand = seededRandom(7);
    const candidates = Array.from({ length: 80 }, (_, i) => ({
      id: `c${i}`,
      lat: 38 + rand() * 8,
      lon: 38 + rand() * 8,
    }));
    for (let q = 0; q < 25; q++) {
      const lat = 38 + rand() * 8;
      const lon = 38 + rand() * 8;
      const fast = nearestTrack(lat, lon, candidates);
      let brute: (typeof candidates)[number] | null = null;
      let bruteRange = Infinity;
      for (const c of candidates) {
        const r = distanceNm(lat, lon, c.lat, c.lon);
        if (r < bruteRange) {
          bruteRange = r;
          brute = c;
        }
      }
      assert.equal(fast?.track.id, brute?.id);
      assert.ok(Math.abs((fast?.rangeNm ?? 0) - bruteRange) < 1e-9);
    }
    assert.equal(nearestTrack(42, 42, []), null);
  });
});

describe('scratch pad persistence', () => {
  test('round-trips through storage and caps length', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    assert.equal(loadScratchPad(storage), '');
    saveScratchPad('freq 251.0\nTOT 1415Z', storage);
    assert.equal(loadScratchPad(storage), 'freq 251.0\nTOT 1415Z');
    saveScratchPad('x'.repeat(MAX_SCRATCH_PAD_CHARS + 10), storage);
    assert.equal(loadScratchPad(storage).length, MAX_SCRATCH_PAD_CHARS);
    assert.equal(sanitizeScratchPad(42), '');
    assert.equal(sanitizeScratchPad(null), '');
  });

  test('storage failures do not throw', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
    };
    assert.equal(loadScratchPad(broken), '');
    saveScratchPad('notes', broken);
  });
});

describe('coordinate formats (DDM/DMS/MGRS)', () => {
  test('DDM and DMS formatting incl. hemisphere and carry', () => {
    assert.equal(formatDDM(51.5074, -0.1278), "N51°30.44' W000°07.67'");
    assert.equal(formatDMS(51.5074, -0.1278), 'N51°30\'26.6" W000°07\'40.1"');
    assert.equal(formatDMS(-33.8568, 151.2153), 'S33°51\'24.5" E151°12\'55.1"');
    assert.equal(formatDMS(41.9999999, 179.9999999), 'N42°00\'00.0" E180°00\'00.0"');
    assert.equal(formatDDM(0, 190), "N00°00.00' W170°00.00'");
  });

  test('MGRS known vectors', () => {
    assert.equal(formatMGRS(0, 0), '31N AA 66021 00000');
    assert.equal(formatMGRS(51.5074, -0.1278), '30U XC 99316 10163');
    assert.equal(formatMGRS(38.8977, -77.0365), '18S UJ 23394 07395');
    assert.equal(formatMGRS(-33.8568, 151.2153), '56H LH 34900 52288');
    assert.equal(formatMGRS(42.24, 42.05), '38T KM 56597 80637');
  });

  test('MGRS zone exceptions (Norway, Svalbard) and polar guard', () => {
    assert.match(formatMGRS(60.39, 5.32), /^32V /);
    assert.match(formatMGRS(78.22, 15.63), /^33X /);
    assert.equal(formatMGRS(89, 0), 'MGRS n/a (polar)');
    assert.equal(formatCoordinates(42.24, 42.05, 'MGRS'), formatMGRS(42.24, 42.05));
    assert.equal(formatCoordinates(42.24, 42.05, 'DDM'), formatDDM(42.24, 42.05));
  });
});

describe('display toggle settings sanitisation', () => {
  test('icon/label toggles and trail length are bounded', () => {
    const defaults = {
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
    } as const;
    const cleaned = sanitizeSettings(
      { showTrackIcons: false, showTrackLabels: 'yes', trailLength: 999 },
      { ...defaults }
    );
    assert.equal(cleaned.showTrackIcons, false);
    assert.equal(cleaned.showTrackLabels, true);
    assert.equal(cleaned.trailLength, 60);
    assert.equal(sanitizeSettings({ trailLength: -5 }, { ...defaults }).trailLength, 0);
    assert.equal(sanitizeSettings({ trailLength: 12.6 }, { ...defaults }).trailLength, 13);
  });
});

describe('theatre support', () => {
  test('all DCS theatres present with sane data', () => {
    const ids = THEATERS.map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of [
      'caucasus', 'persian-gulf', 'syria', 'afghanistan', 'falklands',
      'germany', 'iraq', 'kola', 'marianas', 'marianas-wwii', 'nevada',
      'normandy', 'sinai', 'the-channel',
    ]) {
      assert.ok(ids.includes(id), `missing theatre ${id}`);
    }
    for (const t of THEATERS) {
      assert.ok(t.centerLat >= -90 && t.centerLat <= 90, t.id);
      assert.ok(t.centerLon >= -180 && t.centerLon <= 180, t.id);
      assert.ok(Math.abs(t.magneticVarDeg) <= 30, t.id);
      assert.ok(t.defaultScaleNmPerScreen > 0, t.id);
      assert.ok(t.airbases.length > 0, `${t.id} has airbases`);
      const abIds = t.airbases.map((a) => a.id);
      assert.equal(new Set(abIds).size, abIds.length, `${t.id} airbase ids unique`);
      for (const ab of t.airbases) {
        assert.ok(ab.lat >= -90 && ab.lat <= 90, `${t.id}/${ab.name} lat`);
        assert.ok(ab.lon >= -180 && ab.lon <= 180, `${t.id}/${ab.name} lon`);
        // Airbase within ~15 degrees of theatre centre (catches transposed coords)
        assert.ok(Math.abs(ab.lat - t.centerLat) < 15, `${t.id}/${ab.name} lat near centre`);
        assert.ok(Math.abs(ab.lon - t.centerLon) < 20, `${t.id}/${ab.name} lon near centre`);
      }
    }
  });
});

describe('tags and profiles', () => {
  const profiles = [
    { id: 'p1', name: 'CAP', tags: ['cap'], warningRadiusNm: 40, threatRadiusNm: 20 },
    { id: 'p2', name: 'Tanker', tags: ['tanker', 'cap'], warningRadiusNm: 60 },
  ];

  test('profile radii resolve by tag, first match per radius', () => {
    assert.deepEqual(profileRadiiForTags(['cap'], profiles), {
      warningRadiusNm: 40,
      threatRadiusNm: 20,
    });
    assert.deepEqual(profileRadiiForTags(['tanker'], profiles), { warningRadiusNm: 60 });
    assert.deepEqual(profileRadiiForTags(['unknown'], profiles), {});
    assert.deepEqual(profileRadiiForTags([], profiles), {});
  });

  test('manual radii override profile per radius', () => {
    assert.deepEqual(effectiveRadii({ warningRadiusNm: 10 }, ['cap'], profiles), {
      warningRadiusNm: 10,
      threatRadiusNm: 20,
    });
    assert.deepEqual(effectiveRadii(undefined, ['cap'], profiles), {
      warningRadiusNm: 40,
      threatRadiusNm: 20,
    });
    assert.deepEqual(effectiveRadii({ threatRadiusNm: 5 }, [], profiles), {
      threatRadiusNm: 5,
    });
  });

  test('tag normalisation and @tag search', () => {
    assert.deepEqual(normalizeTags([' CAP ', 'cap', 'Escort Flight', '']), [
      'cap',
      'escort-flight',
    ]);
    assert.equal(tagSearchQuery('@CAP'), 'cap');
    assert.equal(tagSearchQuery('viper'), null);
    assert.equal(tagSearchQuery('@'), null);
    assert.ok(matchesTagSearch(['cap'], 'cap'));
    assert.ok(!matchesTagSearch(['tanker'], 'cap'));
  });

  test('type keys normalise case and whitespace', () => {
    assert.equal(normalizeTypeKey('  F-16CM   Block 50 '), 'f-16cm block 50');
    assert.equal(normalizeTypeKey('Su-27S Flanker-B'), 'su-27s flanker-b');
    assert.equal(normalizeTypeKey('   '), '');
  });

  test('effective tags union track and type tags', () => {
    const typeTags = { 'f-16cm block 50': ['cap', 'escort'] };
    assert.deepEqual(typeTagsFor('F-16CM Block 50', typeTags), ['cap', 'escort']);
    assert.deepEqual(typeTagsFor('A-10C II', typeTags), []);
    assert.deepEqual(effectiveTags(['cap', 'vip'], 'F-16CM Block 50', typeTags), [
      'cap',
      'vip',
      'escort',
    ]);
    // Type tags drive profile radii and @tag search like track tags.
    assert.deepEqual(
      profileRadiiForTags(effectiveTags([], 'F-16CM Block 50', typeTags), profiles),
      { warningRadiusNm: 40, threatRadiusNm: 20 }
    );
    assert.ok(
      matchesTagSearch(effectiveTags([], 'F-16CM Block 50', typeTags), 'escort')
    );
  });

  test('bulk tag-map add/remove is pure and drops empty entries', () => {
    const map = { a: ['cap'], b: ['tanker'] };
    const added = addTagsToTagMap(map, ['a', 'c'], [' Escort ', 'cap']);
    assert.deepEqual(added, { a: ['cap', 'escort'], b: ['tanker'], c: ['escort', 'cap'] });
    assert.deepEqual(map, { a: ['cap'], b: ['tanker'] }); // input untouched
    const removed = removeTagsFromTagMap(added, ['a', 'b', 'c'], ['cap', 'tanker']);
    assert.deepEqual(removed, { a: ['escort'], c: ['escort'] });
    assert.deepEqual(addTagsToTagMap(map, ['a'], []), map);
    assert.deepEqual(removeTagsFromTagMap(map, ['a'], []), map);
  });

  test('common tags are the intersection across a selection', () => {
    assert.deepEqual(commonTags([['cap', 'escort'], ['escort', 'cap'], ['cap']]), ['cap']);
    assert.deepEqual(commonTags([['cap'], []]), []);
    assert.deepEqual(commonTags([]), []);
  });
});


describe('zoom scale limits', () => {
  test('clamps to airfield-close minimum and whole-world maximum', () => {
    assert.equal(MIN_SCALE_NM, 4);
    assert.equal(MAX_SCALE_NM, 20000);
    assert.equal(clampScaleNm(1), 4);
    assert.equal(clampScaleNm(4), 4);
    assert.equal(clampScaleNm(25), 25);
    assert.equal(clampScaleNm(1000), 1000);
    assert.equal(clampScaleNm(16000), 16000);
    assert.equal(clampScaleNm(99999), 20000);
    assert.equal(clampScaleNm(Number.NaN), 20000);
  });

  test('ring and graticule steps shrink with scale', () => {
    assert.equal(ringStepNm(16000), 1000);
    assert.equal(ringStepNm(2000), 500);
    assert.equal(ringStepNm(1000), 200);
    assert.equal(ringStepNm(300), 40);
    assert.equal(ringStepNm(175), 25);
    assert.equal(ringStepNm(100), 10);
    assert.equal(ringStepNm(25), 5);
    assert.equal(ringStepNm(4), 1);
    assert.equal(gridStepDeg(16000), 20);
    assert.equal(gridStepDeg(5000), 10);
    assert.equal(gridStepDeg(2000), 5);
    assert.equal(gridStepDeg(175), 1);
    assert.equal(gridStepDeg(25), 0.1);
    assert.equal(gridStepDeg(4), 0.02);
  });
});
