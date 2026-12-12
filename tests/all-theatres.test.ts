import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ALL_THEATRES_ID,
  AllTheatresTheater,
  EXPLORER_THEATERS,
  THEATERS,
  explorerTheaterById,
} from '../src/data/theaters/index.ts';
import { filterAirbases } from '../src/utils/airbase.ts';
import { buildExtentFeatures } from '../src/utils/maplibre3d.ts';
import { MAX_SCALE_NM } from '../src/utils/scopePerf.ts';

describe('fused All-theatres explorer theatre', () => {
  test('fuses every theatre airbase with namespaced unique ids', () => {
    const total = THEATERS.reduce((n, t) => n + t.airbases.length, 0);
    assert.equal(AllTheatresTheater.airbases.length, total);
    assert.equal(total, 830);

    const ids = new Set(AllTheatresTheater.airbases.map((ab) => ab.id));
    assert.equal(ids.size, total, 'fused airbase ids must be unique');

    // Overlapping theatres share raw ids; both copies survive namespaced.
    assert.ok(ids.has('normandy:ab-biggin-hill'));
    assert.ok(ids.has('the-channel:ab-biggin-hill'));
    assert.ok(ids.has('syria:ab-ben-gurion'));
    assert.ok(ids.has('sinai:ab-ben-gurion'));

    for (const ab of AllTheatresTheater.airbases) {
      assert.ok(ab.theaterId, `${ab.id} missing home theatre id`);
      assert.ok(ab.theaterName, `${ab.id} missing home theatre name`);
      assert.ok(ab.id.startsWith(`${ab.theaterId}:`));
    }
  });

  test('fuses terrain data and watch zones, carries no tracks', () => {
    const sum = (pick: (t: (typeof THEATERS)[number]) => unknown[]) =>
      THEATERS.reduce((n, t) => n + pick(t).length, 0);
    assert.equal(AllTheatresTheater.coastlines.length, sum((t) => t.coastlines));
    assert.equal(AllTheatresTheater.ridges.length, sum((t) => t.ridges));
    assert.equal(AllTheatresTheater.airways.length, sum((t) => t.airways));
    assert.equal(
      AllTheatresTheater.initialWatchZones.length,
      sum((t) => t.initialWatchZones)
    );
    assert.deepEqual(AllTheatresTheater.initialTracks, []);
  });

  test('is explorer-only and never a scope theatre', () => {
    assert.equal(THEATERS.some((t) => t.id === ALL_THEATRES_ID), false);
    assert.equal(EXPLORER_THEATERS[0].id, ALL_THEATRES_ID);
    assert.equal(EXPLORER_THEATERS.length, THEATERS.length + 1);
    assert.equal(explorerTheaterById(ALL_THEATRES_ID), AllTheatresTheater);
    assert.equal(explorerTheaterById('syria').id, 'syria');
    assert.equal(explorerTheaterById('no-such-theatre'), THEATERS[0]);
  });

  test('every theatre declares a sane bounding extent, fused with names', () => {
    for (const t of THEATERS) {
      assert.ok(t.extents.length >= 1, `${t.id} has no extent`);
      for (const e of t.extents) {
        assert.ok(e.minLat < e.maxLat && e.minLon < e.maxLon, `${t.id} extent inverted`);
        assert.ok(e.minLat >= -90 && e.maxLat <= 90, `${t.id} extent latitude`);
        assert.ok(e.minLon >= -180 && e.maxLon <= 180, `${t.id} extent longitude`);
        // Theatre centre inside its own extent.
        assert.ok(t.centerLat >= e.minLat && t.centerLat <= e.maxLat, `${t.id} centre lat`);
        assert.ok(t.centerLon >= e.minLon && t.centerLon <= e.maxLon, `${t.id} centre lon`);
      }
    }
    assert.equal(
      AllTheatresTheater.extents.length,
      THEATERS.reduce((n, t) => n + t.extents.length, 0)
    );
    assert.deepEqual(
      AllTheatresTheater.extents.map((e) => e.name).sort(),
      THEATERS.map((t) => t.name).sort()
    );
  });

  test('default viewport frames the union of theatre extents', () => {
    const minLat = Math.min(...AllTheatresTheater.extents.map((e) => e.minLat));
    const maxLat = Math.max(...AllTheatresTheater.extents.map((e) => e.maxLat));
    const minLon = Math.min(...AllTheatresTheater.extents.map((e) => e.minLon));
    const maxLon = Math.max(...AllTheatresTheater.extents.map((e) => e.maxLon));

    // Centre sits inside the extent, near its midpoint.
    assert.ok(AllTheatresTheater.centerLat > minLat);
    assert.ok(AllTheatresTheater.centerLat < maxLat);
    assert.ok(Math.abs(AllTheatresTheater.centerLon - (minLon + maxLon) / 2) < 1);

    // Width fit: scale (ground NM across screen at centre latitude)
    // must cover the longitude span, with zoom headroom beyond it.
    const cosLat = Math.cos((AllTheatresTheater.centerLat * Math.PI) / 180);
    const widthFitNm = 21600 * cosLat * ((maxLon - minLon) / 360);
    assert.ok(
      AllTheatresTheater.defaultScaleNmPerScreen >= widthFitNm,
      `default scale ${AllTheatresTheater.defaultScaleNmPerScreen} < width fit ${widthFitNm}`
    );
    assert.ok(MAX_SCALE_NM > AllTheatresTheater.defaultScaleNmPerScreen);
  });

  test('extent GeoJSON for the 3D layer is closed rings plus labels', () => {
    const fc = buildExtentFeatures(AllTheatresTheater.extents);
    const rings = fc.features.filter((f) => f.properties.kind === 'extent');
    const labels = fc.features.filter((f) => f.properties.kind === 'extent-label');
    assert.equal(rings.length, 14);
    assert.equal(labels.length, 14);
    for (const ring of rings) {
      const coords = (ring.geometry.coordinates as number[][][])[0];
      assert.equal(coords.length, 5);
      assert.deepEqual(coords[0], coords[4], 'ring must close');
    }
  });

  test('airbase search matches home theatre name', () => {
    const germany = filterAirbases(AllTheatresTheater.airbases, 'Germany');
    assert.equal(germany.length, 247);
    assert.ok(germany.every((ab) => ab.theaterId === 'germany'));

    const wittstock = filterAirbases(AllTheatresTheater.airbases, 'Wittstock');
    assert.equal(wittstock.length, 1);
    assert.equal(wittstock[0].theaterName, 'Germany');
  });
});
