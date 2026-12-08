import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RadarTrack } from '../src/types/gci';
import {
  buildTrackSearchIndex,
  PaletteItem,
  scoreText,
  searchPaletteItems,
  searchTrackIndex,
} from '../src/utils/commandPalette';

function track(partial: Partial<RadarTrack> & { id: string; callsign: string }): RadarTrack {
  return {
    type: 'F-16CM Block 50',
    coalition: 'BLUE',
    domain: 'AIR',
    role: 'FIGHTER',
    lat: 42,
    lon: 42,
    altitudeFt: 25000,
    speedKt: 420,
    headingDeg: 90,
    verticalFpm: 0,
    history: [],
    ...partial,
  };
}

describe('command palette scoring', () => {
  it('ranks exact, prefix, word-prefix, substring and fuzzy in that order', () => {
    const exact = scoreText('viper', 'Viper');
    const prefix = scoreText('viper', 'Viper 1-1');
    const word = scoreText('viper', 'Flight Viper');
    const substring = scoreText('iper', 'Viper 1-1');
    const fuzzy = scoreText('vpr', 'Viper 1-1');
    assert.ok(exact > prefix, `${exact} > ${prefix}`);
    assert.ok(prefix > word, `${prefix} > ${word}`);
    assert.ok(word > substring, `${word} > ${substring}`);
    assert.ok(substring > fuzzy, `${substring} > ${fuzzy}`);
    assert.ok(fuzzy > 0);
    assert.equal(scoreText('zzz', 'Viper 1-1'), 0);
    assert.equal(scoreText('', 'anything'), 1);
  });

  it('groups results in display order, best first within a group', () => {
    const items: PaletteItem[] = [
      { id: 'layer', group: 'Layers & settings', title: 'Map layer: Syria relief' },
      { id: 'theatre', group: 'Theatres', title: 'Syria' },
      { id: 'action', group: 'Actions', title: 'Syria picture call' },
      { id: 'view', group: 'Views', title: 'Radar Scope' },
    ];
    const groups = searchPaletteItems(items, 'syria');
    assert.deepEqual(
      groups.map((g) => g.group),
      ['Actions', 'Theatres', 'Layers & settings']
    );
    // Exact title match wins its group; non-matches are excluded.
    assert.equal(groups[1].items[0].id, 'theatre');
    assert.equal(searchPaletteItems(items, '').length, 4);

    // Operator profiles sit between Servers and Layers & settings.
    const profileItems: PaletteItem[] = [
      { id: 'layer2', group: 'Layers & settings', title: 'Profile layer' },
      { id: 'load', group: 'Operator profiles', title: 'Load profile: GAW' },
      { id: 'server2', group: 'Servers', title: 'Profile server' },
    ];
    assert.deepEqual(
      searchPaletteItems(profileItems, 'profile').map((g) => g.group),
      ['Servers', 'Operator profiles', 'Layers & settings']
    );
    assert.equal(searchPaletteItems(items, 'no-such-thing').length, 0);
  });

  it('matches keywords and the ? shortcuts query', () => {
    const items: PaletteItem[] = [
      {
        id: 'shortcut',
        group: 'Keyboard shortcuts',
        title: 'Open command palette',
        keywords: '? shortcut help keys keyboard',
        hint: 'Ctrl/⌘ K',
      },
      { id: 'view', group: 'Views', title: 'Radar Scope' },
    ];
    const groups = searchPaletteItems(items, '?');
    assert.equal(groups.length, 1);
    assert.equal(groups[0].group, 'Keyboard shortcuts');
  });
});

describe('command palette track search', () => {
  const tracks = [
    track({ id: '1', callsign: 'Viper 1-1' }),
    track({ id: '2', callsign: 'Viper 1-2' }),
    track({ id: '3', callsign: 'Flanker 41', type: 'Su-27', coalition: 'RED' }),
    track({ id: '4', callsign: 'Texaco 1-1', type: 'KC-135', role: 'TANKER', watched: true }),
    track({ id: '5', callsign: 'Hawg 3-1', type: 'A-10C', domain: 'AIR' }),
  ];
  const tags: Record<string, string[]> = { '1': ['cap'], '3': ['cap', 'hostile'] };
  const index = buildTrackSearchIndex(tracks, (t) => tags[t.id] ?? []);

  it('finds tracks by callsign, type and fuzzy query', () => {
    assert.deepEqual(
      searchTrackIndex(index, 'viper').entries.map((e) => e.track.id),
      ['1', '2']
    );
    assert.deepEqual(
      searchTrackIndex(index, 'su-27').entries.map((e) => e.track.id),
      ['3']
    );
    assert.ok(searchTrackIndex(index, 'vpr').entries.some((e) => e.track.id === '1'));
    assert.equal(searchTrackIndex(index, 'zzzz').total, 0);
  });

  it('@tag queries match tags only', () => {
    assert.deepEqual(
      searchTrackIndex(index, '@cap').entries.map((e) => e.track.id).sort(),
      ['1', '3']
    );
    assert.deepEqual(
      searchTrackIndex(index, '@hostile').entries.map((e) => e.track.id),
      ['3']
    );
    // Callsign text does not leak into tag mode.
    assert.equal(searchTrackIndex(index, '@viper').total, 0);
  });

  it('caps results, reports the total, and floats watched first when browsing', () => {
    const many = Array.from({ length: 1107 }, (_, i) =>
      track({ id: `t${i}`, callsign: `Unit ${i}`, domain: i < 20 ? 'AIR' : 'GROUND' })
    );
    const bigIndex = buildTrackSearchIndex(many, () => []);
    const result = searchTrackIndex(bigIndex, 'unit', 30);
    assert.equal(result.entries.length, 30);
    assert.equal(result.total, 1107);

    const browse = searchTrackIndex(index, '', 2);
    assert.equal(browse.entries[0].track.id, '4'); // watched first
    assert.equal(browse.total, 5);
  });
});
