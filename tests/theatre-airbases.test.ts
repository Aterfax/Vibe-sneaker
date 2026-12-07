import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { THEATERS } from '../src/data/theaters/index.ts';

// Minimum airbase counts per theatre. The three original theatres
// (Caucasus, Persian Gulf, Syria) carry the full DCS airfield lists;
// thresholds guard against regressions to the old partial lists.
const MIN_AIRBASES: Record<string, number> = {
  caucasus: 21,
  'persian-gulf': 30,
  syria: 60,
};

// Generous theatre bounding boxes [minLat, maxLat, minLon, maxLon];
// catches transposed or sign-flipped coordinates.
const BBOX: Record<string, [number, number, number, number]> = {
  caucasus: [40.5, 46.0, 36.0, 46.0],
  'persian-gulf': [22.0, 31.0, 51.0, 58.5],
  syria: [31.5, 38.0, 31.5, 41.0],
};

describe('theatre airbase completeness', () => {
  for (const [id, min] of Object.entries(MIN_AIRBASES)) {
    test(`${id} has at least ${min} airbases`, () => {
      const theatre = THEATERS.find((t) => t.id === id);
      assert.ok(theatre, `missing theatre ${id}`);
      assert.ok(
        theatre.airbases.length >= min,
        `${id} has ${theatre.airbases.length} airbases, expected >= ${min}`,
      );
    });
  }

  test('original-theatre airbases are sane and uniquely identified', () => {
    for (const id of Object.keys(MIN_AIRBASES)) {
      const theatre = THEATERS.find((t) => t.id === id);
      assert.ok(theatre, `missing theatre ${id}`);
      const [minLat, maxLat, minLon, maxLon] = BBOX[id];
      const ids = theatre.airbases.map((a) => a.id);
      assert.equal(new Set(ids).size, ids.length, `${id} airbase ids unique`);
      for (const ab of theatre.airbases) {
        assert.ok(ab.lat >= minLat && ab.lat <= maxLat, `${id}/${ab.name} lat ${ab.lat} in bbox`);
        assert.ok(ab.lon >= minLon && ab.lon <= maxLon, `${id}/${ab.name} lon ${ab.lon} in bbox`);
        assert.ok(
          ab.runwayHdg >= 0 && ab.runwayHdg <= 359,
          `${id}/${ab.name} runwayHdg ${ab.runwayHdg} in 0-359`,
        );
        assert.ok(ab.name.length > 0, `${id}/${ab.id} has a name`);
      }
    }
  });
});

// The eight newer theatres once inherited runwayHdg values of ~0-3/357-359
// for nearly every airbase (radians rounded as if degrees). Guard against
// that regression: headings are runway axes, so expect a real spread.
const NEWER_THEATRES = [
  'afghanistan',
  'falklands',
  'kola',
  'marianas',
  'nevada',
  'normandy',
  'sinai',
  'the-channel',
];

describe('newer-theatre runway headings', () => {
  for (const id of NEWER_THEATRES) {
    test(`${id} runway headings have a plausible spread`, () => {
      const theatre = THEATERS.find((t) => t.id === id);
      assert.ok(theatre, `missing theatre ${id}`);
      const headings = theatre.airbases.map((a) => a.runwayHdg);
      assert.ok(headings.length > 0, `${id} has airbases`);
      for (const h of headings) {
        assert.ok(h >= 0 && h <= 359, `${id} runwayHdg ${h} in 0-359`);
      }
      const nearNorth = headings.filter((h) => h <= 5 || h >= 175).length;
      assert.ok(
        nearNorth < headings.length / 2,
        `${id}: ${nearNorth}/${headings.length} headings near north axis`,
      );
      assert.ok(
        new Set(headings).size >= Math.min(8, headings.length),
        `${id}: only ${new Set(headings).size} distinct headings`,
      );
      assert.ok(
        Math.max(...headings) - Math.min(...headings) > 60,
        `${id}: heading range too narrow`,
      );
    });
  }
});
