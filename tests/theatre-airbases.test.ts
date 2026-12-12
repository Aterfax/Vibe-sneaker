import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { THEATERS } from '../src/data/theaters/index.ts';

// Minimum airbase counts per theatre, matching the live-probe DCS
// extraction; thresholds guard against regressions to partial lists.
// Afghanistan excludes three FOB markers the extraction reports at 0,0.
const MIN_AIRBASES: Record<string, number> = {
  afghanistan: 26,
  caucasus: 21,
  falklands: 27,
  germany: 247,
  iraq: 20,
  kola: 40,
  marianas: 8,
  'marianas-wwii': 11,
  nevada: 17,
  normandy: 90,
  'persian-gulf': 30,
  sinai: 56,
  syria: 225,
  'the-channel': 12,
};

// Generous theatre bounding boxes [minLat, maxLat, minLon, maxLon];
// catches transposed, sign-flipped or placeholder (0,0) coordinates.
const BBOX: Record<string, [number, number, number, number]> = {
  afghanistan: [30.0, 36.5, 61.0, 71.0],
  caucasus: [40.5, 46.0, 36.0, 46.0],
  falklands: [-55.5, -47.5, -73.5, -57.0],
  germany: [47.0, 56.5, 5.0, 17.0],
  iraq: [29.0, 37.0, 39.0, 51.0],
  kola: [64.0, 72.0, 14.0, 35.0],
  marianas: [13.0, 18.5, 144.0, 146.5],
  'marianas-wwii': [13.0, 18.5, 144.0, 146.5],
  nevada: [34.5, 39.0, -119.0, -113.5],
  normandy: [48.0, 52.0, -3.0, 3.0],
  'persian-gulf': [22.0, 31.0, 51.0, 58.5],
  sinai: [26.0, 34.5, 29.0, 37.0],
  syria: [31.0, 38.5, 32.0, 41.0],
  'the-channel': [49.5, 52.0, -0.5, 3.5],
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

  test('theatre airbases are sane and uniquely identified', () => {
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

// The newer theatres once inherited runwayHdg values of ~0-3/357-359
// for nearly every airbase (radians rounded as if degrees). Guard against
// that regression: headings are runway axes, so expect a real spread.
// Syria is excluded: most of its entries are heliport markers with no
// runway (runwayHdg 0), which would swamp the near-north count.
const NEWER_THEATRES = [
  'afghanistan',
  'falklands',
  'germany',
  'iraq',
  'kola',
  'marianas',
  'marianas-wwii',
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
