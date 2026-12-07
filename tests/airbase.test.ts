import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Airbase } from '../src/types/gci.ts';
import {
  airbaseBullseyeBraa,
  filterAirbases,
  nearestAirbase,
} from '../src/utils/airbase.ts';

const ab = (id: string, name: string, icao: string, lat: number, lon: number): Airbase => ({
  id,
  name,
  icao,
  coalition: 'NEUTRAL',
  lat,
  lon,
  elevationFt: 100,
  runwayHdg: 90,
});

const fields = [
  ab('ab-a', 'Alpha', 'AAAA', 40, 40),
  ab('ab-b', 'Bravo', 'BBBB', 41, 41),
  ab('ab-c', 'Charlie', '', 42, 42),
];
// 100 px per degree, origin at 40/40.
const project = (lat: number, lon: number) => ({
  x: (lon - 40) * 100,
  y: (40 - lat) * 100,
});

describe('nearestAirbase', () => {
  test('returns the closest airbase within the radius', () => {
    assert.equal(nearestAirbase(fields, 105, -95, project, 20)?.id, 'ab-b');
    assert.equal(nearestAirbase(fields, 2, -3, project, 20)?.id, 'ab-a');
  });

  test('returns undefined for an empty-map click', () => {
    assert.equal(nearestAirbase(fields, 500, 500, project, 20), undefined);
    assert.equal(nearestAirbase([], 0, 0, project, 20), undefined);
  });

  test('boundary is exclusive of the exact radius', () => {
    assert.equal(nearestAirbase(fields, 20, 0, project, 20), undefined);
    assert.equal(nearestAirbase(fields, 19, 0, project, 20)?.id, 'ab-a');
  });
});

describe('airbaseBullseyeBraa', () => {
  test('bearing/range from bullseye, magnetic variation applied', () => {
    const bullseye = { lat: 40, lon: 40 };
    const north = ab('ab-n', 'North', '', 41, 40);
    const trueBraa = airbaseBullseyeBraa(bullseye, north, 10, false);
    assert.ok(Math.abs(trueBraa.bearingDeg - 0) < 0.01);
    assert.ok(Math.abs(trueBraa.rangeNm - 60) < 0.5);
    const magBraa = airbaseBullseyeBraa(bullseye, north, 10, true);
    assert.ok(Math.abs(magBraa.bearingDeg - 350) < 0.01);
  });
});

describe('filterAirbases', () => {
  test('sorts by name and filters on name or ICAO, case-insensitive', () => {
    assert.deepEqual(
      filterAirbases(fields, '').map((f) => f.id),
      ['ab-a', 'ab-b', 'ab-c']
    );
    assert.deepEqual(
      filterAirbases(fields, 'brav').map((f) => f.id),
      ['ab-b']
    );
    assert.deepEqual(
      filterAirbases(fields, 'aaaa').map((f) => f.id),
      ['ab-a']
    );
    assert.deepEqual(filterAirbases(fields, 'zzz'), []);
  });
});
