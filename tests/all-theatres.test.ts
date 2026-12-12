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

  test('default viewport frames the full airbase extent', () => {
    const lats = AllTheatresTheater.airbases.map((ab) => ab.lat);
    const lons = AllTheatresTheater.airbases.map((ab) => ab.lon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);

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

  test('airbase search matches home theatre name', () => {
    const germany = filterAirbases(AllTheatresTheater.airbases, 'Germany');
    assert.equal(germany.length, 247);
    assert.ok(germany.every((ab) => ab.theaterId === 'germany'));

    const wittstock = filterAirbases(AllTheatresTheater.airbases, 'Wittstock');
    assert.equal(wittstock.length, 1);
    assert.equal(wittstock[0].theaterName, 'Germany');
  });
});
