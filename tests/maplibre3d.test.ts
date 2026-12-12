import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RadarTrack, WatchZone } from '../src/types/gci';
import {
  buildAirbaseFeatures,
  buildRangeRingFeatures,
  buildThreatRingFeatures,
  buildTrackFeatures,
  buildTrailFeatures,
  buildWatchZoneFeatures,
  circleRing,
  scaleNmToZoom,
  staticSourceKey,
  zoomToScaleNm,
} from '../src/utils/maplibre3d';

const track = (patch: Partial<RadarTrack>): RadarTrack => ({
  id: 't1',
  callsign: 'VIPER 1',
  type: 'F-16CM',
  coalition: 'BLUE',
  domain: 'AIR',
  role: 'FIGHTER',
  lat: 42,
  lon: 42,
  altitudeFt: 25000,
  speedKt: 450,
  headingDeg: 90,
  verticalFpm: 0,
  history: [
    { lat: 41.9, lon: 41.9, altFt: 24000, t: 0 },
    { lat: 41.95, lon: 41.95, altFt: 24500, t: 10 },
  ],
  ...patch,
});

test('scale <-> zoom round-trips and respects closer-zoom floor', () => {
  for (const scale of [4, 12, 60, 200, 550, 16000]) {
    const zoom = scaleNmToZoom(scale, 42, 1400);
    const back = zoomToScaleNm(zoom, 42, 1400);
    assert.ok(Math.abs(back - scale) / scale < 0.01, `${scale} -> ${zoom} -> ${back}`);
  }
  // 4 NM viewport needs roughly z13-15; 550 NM roughly z6-8; the fused
  // All-theatres scale needs zoom below 2, floored at 0 (whole world).
  assert.ok(scaleNmToZoom(4, 42, 1400) > 12.5);
  assert.ok(scaleNmToZoom(550, 42, 1400) < 9);
  assert.ok(scaleNmToZoom(16000, 18, 1400) < 2);
  assert.equal(scaleNmToZoom(20000, 18, 400), 0);
  assert.equal(zoomToScaleNm(20, 42, 1400), 4);
  assert.equal(zoomToScaleNm(0, 42, 1400), 20000);
});

test('track features label air tracks only unless selected/watched', () => {
  const tracks = [
    track({ id: 'air' }),
    track({ id: 'gnd', domain: 'GROUND', callsign: 'SAM 1' }),
    track({ id: 'gnd-sel', domain: 'GROUND', callsign: 'SAM 2' }),
  ];
  const fc = buildTrackFeatures(tracks, {
    selectedIds: new Set(['gnd-sel']),
    primaryId: 'gnd-sel',
    showIcons: true,
    showLabels: true,
  });
  const byId = Object.fromEntries(fc.features.map((f) => [f.properties.id, f.properties]));
  assert.match(String(byId.air.label), /VIPER 1\nFL250/);
  assert.equal(byId.gnd.label, '');
  assert.match(String(byId['gnd-sel'].label), /SAM 2/);
  assert.equal(byId['gnd-sel'].primary, 1);

  const hidden = buildTrackFeatures(tracks, {
    selectedIds: new Set(),
    primaryId: null,
    showIcons: false,
    showLabels: false,
  });
  assert.ok(hidden.features.every((f) => f.properties.label === '' && f.properties.showIcon === 0));
});

test('trails only for air tracks with history, capped by trailLength', () => {
  const fc = buildTrailFeatures(
    [track({ id: 'a' }), track({ id: 'g', domain: 'GROUND' }), track({ id: 'h', history: [] })],
    25
  );
  assert.equal(fc.features.length, 1);
  assert.equal(buildTrailFeatures([track({})], 0).features.length, 0);
});

test('circle ring is closed and roughly the right radius', () => {
  const ring = circleRing(42, 42, 60, 36);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  const maxLat = Math.max(...ring.map(([, lat]) => lat));
  assert.ok(Math.abs(maxLat - 43) < 0.05); // 60 NM = 1 degree of latitude
});

test('range rings, watch zones, airbases, threat cap', () => {
  const rings = buildRangeRingFeatures({ name: 'BULLSEYE', lat: 42, lon: 42 }, 25);
  assert.equal(rings.features.length, 7);
  assert.equal(rings.features[0].properties.kind, 'bullseye');

  const zone: WatchZone = {
    id: 'z1', label: 'CAP', shape: 'RECTANGLE', lat: 42, lon: 42,
    radiusNm: 20, widthNm: 40, heightNm: 20, angleDeg: 30,
    watchCoalition: 'RED', enabled: true, breachedIds: ['x'],
  };
  const zones = buildWatchZoneFeatures([zone, { ...zone, id: 'z2', enabled: false }]);
  assert.equal(zones.features.length, 1);
  assert.equal(zones.features[0].properties.alert, 1);

  const abs = buildAirbaseFeatures(
    [{ id: 'ab1', name: 'Batumi', icao: 'UGSB', coalition: 'BLUE', lat: 41.6, lon: 41.6, elevationFt: 105, runwayHdg: 126 }],
    'ab1'
  );
  assert.equal(abs.features[0].properties.name, 'UGSB Batumi');
  assert.equal(abs.features[0].properties.selected, 1);

  const many = Array.from({ length: 150 }, (_, i) =>
    track({ id: `r${i}`, coalition: 'RED', threatRadiusNm: 40, lat: 42 + i * 0.01 })
  );
  assert.equal(buildThreatRingFeatures(many, 42, 42).features.length, 100);
});

test('GAW-scale picture: labels and payload stay bounded at 1,107 entities', () => {
  // Measured GAW peak (2026-12-07 recording): 1,107 concurrent,
  // ~20 air and the rest ground/sea/misc.
  const tracks: RadarTrack[] = [];
  for (let i = 0; i < 1107; i++) {
    const domain = i < 20 ? 'AIR' : i < 745 ? 'GROUND' : 'SEA';
    tracks.push(
      track({
        id: `t${i}`,
        domain,
        coalition: i % 2 ? 'RED' : 'BLUE',
        lat: 41 + (i % 300) / 100,
        lon: 40 + (i % 400) / 100,
        threatRadiusNm: domain === 'AIR' && i % 2 ? 40 : undefined,
      })
    );
  }
  const fc = buildTrackFeatures(tracks, {
    selectedIds: new Set(['t500']),
    primaryId: 't500',
    showIcons: true,
    showLabels: true,
  });
  assert.equal(fc.features.length, 1107);
  // Labels only for the 20 air tracks plus the selected ground track.
  assert.equal(fc.features.filter((f) => f.properties.label !== '').length, 21);
  // No unused properties: each one is cloned to the worker at 10 Hz.
  assert.deepEqual(Object.keys(fc.features[0].properties).sort(), [
    'coalition', 'domain', 'heading', 'id', 'label',
    'primary', 'selected', 'showIcon', 'watched',
  ]);
  assert.equal(buildTrailFeatures(tracks, 25).features.length, 20);
  assert.ok(buildThreatRingFeatures(tracks, 42, 42).features.length <= 100);
});

test('static source key is value-stable and changes on real edits', () => {
  const zone: WatchZone = {
    id: 'z1', label: 'CAP', shape: 'CIRCLE', lat: 42, lon: 42,
    radiusNm: 20, widthNm: 40, heightNm: 20, angleDeg: 0,
    watchCoalition: 'RED', enabled: true, breachedIds: [],
  };
  const base = {
    airbases: [
      { id: 'ab1', name: 'Batumi', icao: 'UGSB', coalition: 'BLUE' as const, lat: 41.6, lon: 41.6, elevationFt: 105, runwayHdg: 126 },
    ],
    selectedAirbaseId: null,
    showAirbases: true,
    bullseye: { name: 'BULLSEYE', lat: 42, lon: 42 },
    ringStepNm: 25,
    showRings: true,
    watchZones: [zone],
  };
  // Fresh objects with the same values (per-render prop rebuilds)
  // must not trigger a re-send.
  assert.equal(
    staticSourceKey(base),
    staticSourceKey({ ...base, bullseye: { ...base.bullseye }, watchZones: [{ ...zone }] })
  );
  assert.notEqual(staticSourceKey(base), staticSourceKey({ ...base, selectedAirbaseId: 'ab1' }));
  assert.notEqual(staticSourceKey(base), staticSourceKey({ ...base, ringStepNm: 10 }));
  assert.notEqual(staticSourceKey(base), staticSourceKey({ ...base, showAirbases: false }));
  assert.notEqual(
    staticSourceKey(base),
    staticSourceKey({ ...base, watchZones: [{ ...zone, breachedIds: ['x'] }] })
  );
});

import {
  chevronTriangles,
  displayAltitudeM,
  nearestPick,
  ringSegments,
  stalkVisible,
} from '../src/utils/maplibre3d';

test('display altitude: true MSL, DEM-error clamp only within band', () => {
  // FL250 over 500 m terrain: untouched.
  assert.equal(displayAltitudeM(25000, 500), 25000 * 0.3048);
  // 30 m below DEM (DCS/DEM mismatch on a mountain airfield): clamp.
  const terrain = 1500;
  const slightlyBelowFt = (terrain - 30) / 0.3048;
  assert.equal(displayAltitudeM(slightlyBelowFt, terrain), terrain);
  // 300 m below DEM: true altitude kept (canyon geometry / bad data),
  // depth testing hides it behind terrain as it should.
  const wellBelowFt = (terrain - 300) / 0.3048;
  assert.ok(Math.abs(displayAltitudeM(wellBelowFt, terrain) - (terrain - 300)) < 0.01);
  // No DEM yet: true altitude.
  assert.equal(displayAltitudeM(1000, null), 304.8);
});

test('stalk visibility threshold is AGL-based', () => {
  assert.equal(stalkVisible(500, 400), true); // 100 m AGL
  assert.equal(stalkVisible(420, 400), false); // 20 m AGL: clutter
  assert.equal(stalkVisible(400, 400), false); // on terrain
  assert.equal(stalkVisible(100, null), true); // no DEM: assume sea level
  assert.equal(stalkVisible(10, null), false);
});

test('chevron geometry points forward with tail notch', () => {
  const tris = chevronTriangles(15);
  assert.equal(tris.length, 6);
  const ys = tris.map(([, y]) => y);
  assert.equal(Math.max(...ys), 15); // nose furthest forward
  assert.ok(tris.some(([x, y]) => x === 0 && y === -4.5)); // notch
  const ring = ringSegments(20, 28);
  assert.equal(ring.length, 56);
  for (const [x, y] of ring) assert.ok(Math.abs(Math.hypot(x, y) - 20) < 1e-9);
});

test('nearest pick respects radius and chooses closest', () => {
  const pts = [
    { id: 'a', x: 100, y: 100 },
    { id: 'b', x: 110, y: 100 },
  ];
  assert.equal(nearestPick(pts, { x: 108, y: 100 }, 20)?.id, 'b');
  assert.equal(nearestPick(pts, { x: 200, y: 200 }, 20), null);
  assert.equal(nearestPick([], { x: 0, y: 0 }, 20), null);
});
