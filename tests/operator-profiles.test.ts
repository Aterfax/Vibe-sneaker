import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type {
  OperatorProfile,
  OperatorProfileSnapshot,
  ScopeSettings,
} from '../src/types/gci';
import {
  canonicalOperatorProfileSnapshot,
  createOperatorProfile,
  createOperatorProfileSnapshot,
  deleteOperatorProfile,
  duplicateOperatorProfile,
  emptyOperatorProfilesStore,
  exportOperatorProfiles,
  isOperatorProfileDirty,
  loadOperatorProfiles,
  MAX_OPERATOR_PROFILES,
  MAX_OPERATOR_PROFILES_SERIALIZED_BYTES,
  mergeImportedOperatorProfiles,
  OPERATOR_PROFILES_STORAGE_KEY,
  OperatorProfileSnapshotDefaults,
  parseOperatorProfilesImport,
  renameOperatorProfile,
  replaceWithImportedOperatorProfiles,
  sanitizeOperatorProfileSnapshot,
  saveOperatorProfiles,
  serializeOperatorProfilesStore,
  setDefaultOperatorProfile,
  setOperatorProfileAutoLoadServer,
  uniqueOperatorProfileName,
  updateOperatorProfileSnapshot,
} from '../src/utils/operatorProfiles';
import type { StorageLike } from '../src/utils/operatorState';

const SETTINGS: ScopeSettings = {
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

const DEFAULTS: OperatorProfileSnapshotDefaults = {
  settings: SETTINGS,
  serverId: null,
  scopeViewport: { centerLat: 42.5, centerLon: 43.5, scaleNm: 175 },
  explorer: {
    theaterId: 'caucasus',
    viewport: { centerLat: 42.5, centerLon: 43.5, scaleNm: 175 },
  },
};

function snapshot(partial: Partial<OperatorProfileSnapshot> = {}): OperatorProfileSnapshot {
  return {
    settings: { ...SETTINGS },
    serverId: 'srv-local-sim',
    scopeViewport: { centerLat: 42.1, centerLon: 41.9, scaleNm: 140 },
    explorer: {
      theaterId: 'syria',
      viewport: { centerLat: 35, centerLon: 38, scaleNm: 185 },
    },
    watchZonesByTheater: {
      caucasus: [
        {
          id: 'wz-1',
          label: 'CAP station',
          shape: 'CIRCLE',
          lat: 42,
          lon: 42,
          radiusNm: 30,
          widthNm: 40,
          heightNm: 40,
          angleDeg: 0,
          watchCoalition: 'RED',
          enabled: true,
          breachedIds: ['red-1'],
        },
      ],
    },
    annotationsByTheater: {
      caucasus: [
        {
          id: 'ann-1',
          kind: 'MARKPOINT',
          name: 'Markpoint 1',
          points: [{ lat: 42.2, lon: 41.8 }],
        },
      ],
    },
    trackRadiiByTheater: { caucasus: { 'blue-1': { warningRadiusNm: 40 } } },
    trackTagsByTheater: { caucasus: { 'blue-1': ['cap'] } },
    typeTags: { 'f-16cm': ['cap'] },
    tagProfiles: [{ id: 'tp-1', name: 'CAP', tags: ['cap'], warningRadiusNm: 40 }],
    groundVisibilityByServer: { 'srv-local-sim': 'friendly' },
    ...partial,
  };
}

let idCounter = 0;
const idFactory = () => `profile-${++idCounter}`;

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

describe('operator profile snapshots', () => {
  it('strips breach state, deep-copies, and excludes scratch/watched fields', () => {
    const input = snapshot();
    const created = createOperatorProfileSnapshot({
      ...input,
      // Fields that must never enter a profile, even if present.
      ...({ scratchPad: 'freq 251.0', watchedIds: ['blue-1'] } as object),
    } as OperatorProfileSnapshot);
    assert.deepEqual(created.watchZonesByTheater.caucasus[0].breachedIds, []);
    assert.equal('scratchPad' in created, false);
    assert.equal('watchedIds' in created, false);

    // Mutating live state afterwards cannot mutate the snapshot.
    input.settings.mapLayer = 'vector-radar';
    input.watchZonesByTheater.caucasus[0].label = 'Changed';
    input.annotationsByTheater.caucasus[0].points[0].lat = 0;
    assert.equal(created.settings.mapLayer, 'esri-dark-gray');
    assert.equal(created.watchZonesByTheater.caucasus[0].label, 'CAP station');
    assert.equal(created.annotationsByTheater.caucasus[0].points[0].lat, 42.2);
  });

  it('sanitises untrusted snapshots: unknown fields ignored, invalid defaulted', () => {
    const clean = sanitizeOperatorProfileSnapshot(
      {
        settings: { mapLayer: 'not-a-layer', showTrails: 'yes', trailLength: 999 },
        serverId: 'bad server id!',
        scopeViewport: { centerLat: 999, centerLon: -999, scaleNm: 99999 },
        explorer: { theaterId: '  ', viewport: null },
        watchZonesByTheater: { caucasus: [{ id: 'x' }, null, 'junk'] },
        annotationsByTheater: 'junk',
        groundVisibilityByServer: { 'srv-a': 'everything', 'srv-b': 'none' },
        tagProfiles: [{ id: 'tp', name: 'CAP', tags: [' CAP '] }],
        somethingUnknown: { nested: true },
      },
      DEFAULTS
    );
    assert.equal(clean.settings.mapLayer, SETTINGS.mapLayer);
    assert.equal(clean.settings.showTrails, SETTINGS.showTrails);
    assert.equal(clean.settings.trailLength, 60);
    assert.equal(clean.serverId, null);
    assert.deepEqual(clean.scopeViewport, { centerLat: 90, centerLon: -180, scaleNm: 20000 });
    assert.equal(clean.explorer.theaterId, 'caucasus');
    assert.deepEqual(clean.explorer.viewport, DEFAULTS.explorer.viewport);
    assert.deepEqual(clean.watchZonesByTheater, { caucasus: [] });
    assert.deepEqual(clean.annotationsByTheater, {});
    assert.deepEqual(clean.groundVisibilityByServer, { 'srv-b': 'none' });
    assert.deepEqual(clean.tagProfiles[0].tags, ['cap']);
    assert.equal('somethingUnknown' in clean, false);
  });

  it('keeps a well-formed unknown server id and explicit null', () => {
    assert.equal(
      sanitizeOperatorProfileSnapshot({ serverId: 'srv-gone' }, DEFAULTS).serverId,
      'srv-gone'
    );
    assert.equal(
      sanitizeOperatorProfileSnapshot({ serverId: null }, { ...DEFAULTS, serverId: 'srv-x' })
        .serverId,
      null
    );
    // Missing falls back to the default.
    assert.equal(
      sanitizeOperatorProfileSnapshot({}, { ...DEFAULTS, serverId: 'srv-x' }).serverId,
      'srv-x'
    );
  });
});

describe('operator profile storage', () => {
  it('round-trips through storage with active/default selections', () => {
    const storage = memoryStorage();
    let store = emptyOperatorProfilesStore();
    const created = createOperatorProfile(store, 'GAW CAP', snapshot(), 1000, idFactory);
    store = setDefaultOperatorProfile(created.store, created.profile.id);
    assert.deepEqual(saveOperatorProfiles(store, storage), { ok: true });

    const loaded = loadOperatorProfiles(DEFAULTS, storage);
    assert.equal(loaded.profiles.length, 1);
    assert.equal(loaded.profiles[0].name, 'GAW CAP');
    assert.equal(loaded.activeProfileId, created.profile.id);
    assert.equal(loaded.defaultProfileId, created.profile.id);
    assert.deepEqual(loaded.profiles[0].snapshot, created.profile.snapshot);
  });

  it('corrupt storage yields an empty store, never a crash', () => {
    for (const raw of ['not json', '"string"', '[]', '{"profiles":"junk"}', 'null']) {
      const loaded = loadOperatorProfiles(
        DEFAULTS,
        memoryStorage({ [OPERATOR_PROFILES_STORAGE_KEY]: raw })
      );
      assert.deepEqual(loaded, emptyOperatorProfilesStore(), raw);
    }
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
    };
    assert.deepEqual(loadOperatorProfiles(DEFAULTS, throwing), emptyOperatorProfilesStore());
  });

  it('drops dangling active/default ids, dedupes ids, caps at 30', () => {
    const profiles = Array.from({ length: MAX_OPERATOR_PROFILES + 5 }, (_, i) => ({
      id: i < 2 ? 'same-id' : `p-${i}`,
      name: `Profile ${i}`,
      snapshot: snapshot(),
    }));
    const loaded = loadOperatorProfiles(
      DEFAULTS,
      memoryStorage({
        [OPERATOR_PROFILES_STORAGE_KEY]: JSON.stringify({
          version: 1,
          profiles,
          activeProfileId: 'missing',
          defaultProfileId: 'also-missing',
        }),
      })
    );
    assert.equal(loaded.profiles.length, MAX_OPERATOR_PROFILES);
    assert.equal(new Set(loaded.profiles.map((p) => p.id)).size, MAX_OPERATOR_PROFILES);
    assert.equal(loaded.activeProfileId, null);
    assert.equal(loaded.defaultProfileId, null);
  });

  it('enforces the serialised size guard with a clear error', () => {
    const huge = snapshot({
      watchZonesByTheater: {
        caucasus: [
          {
            id: 'wz-huge',
            label: 'x'.repeat(MAX_OPERATOR_PROFILES_SERIALIZED_BYTES),
            shape: 'CIRCLE',
            lat: 42,
            lon: 42,
            radiusNm: 30,
            widthNm: 40,
            heightNm: 40,
            angleDeg: 0,
            watchCoalition: 'RED',
            enabled: true,
            breachedIds: [],
          },
        ],
      },
    });
    const profile: OperatorProfile = {
      id: 'huge',
      name: 'Huge',
      createdAt: 1,
      updatedAt: 1,
      snapshot: huge,
    };
    const store = { ...emptyOperatorProfilesStore(), profiles: [profile] };
    assert.ok(
      serializeOperatorProfilesStore(store).length > MAX_OPERATOR_PROFILES_SERIALIZED_BYTES
    );
    const storage = memoryStorage();
    const result = saveOperatorProfiles(store, storage);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /too large to save/);
    // Nothing was written.
    assert.equal(storage.data[OPERATOR_PROFILES_STORAGE_KEY], undefined);
  });

  it('reports storage quota failures instead of throwing', () => {
    const quota: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const result = saveOperatorProfiles(emptyOperatorProfilesStore(), quota);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, /quota/i);
  });
});

describe('operator profile CRUD', () => {
  it('creates with unique names and marks active; 31st profile is refused', () => {
    let store = emptyOperatorProfilesStore();
    const first = createOperatorProfile(store, 'GAW', snapshot(), 1000, idFactory);
    store = first.store;
    assert.equal(store.activeProfileId, first.profile.id);
    const second = createOperatorProfile(store, 'gaw', snapshot(), 1001, idFactory);
    assert.equal(second.profile.name, 'gaw 2');

    for (let i = store.profiles.length; i < MAX_OPERATOR_PROFILES; i++) {
      store = createOperatorProfile(store, `P${i}`, snapshot(), 1000 + i, idFactory).store;
    }
    assert.throws(
      () => createOperatorProfile(store, 'One too many', snapshot(), 2000, idFactory),
      /limit reached \(30\)/
    );
  });

  it('truncates names to 60 chars, suffix included', () => {
    const long = 'x'.repeat(80);
    assert.equal(uniqueOperatorProfileName(long, []).length, 60);
    const clash = uniqueOperatorProfileName('y'.repeat(60), ['y'.repeat(60)]);
    assert.equal(clash.length, 60);
    assert.ok(clash.endsWith(' 2'));
    assert.equal(uniqueOperatorProfileName('  ', []), 'Operator profile');
  });

  it('updates, renames (unique-ified), duplicates without auto-load/default', () => {
    let store = emptyOperatorProfilesStore();
    const a = createOperatorProfile(store, 'Alpha', snapshot(), 1000, idFactory);
    store = a.store;
    store = createOperatorProfile(store, 'Bravo', snapshot(), 1000, idFactory).store;
    store = setDefaultOperatorProfile(store, a.profile.id);
    store = setOperatorProfileAutoLoadServer(store, a.profile.id, 'srv-local-sim');

    const updated = updateOperatorProfileSnapshot(
      store,
      a.profile.id,
      snapshot({ serverId: 'srv-other' }),
      2000
    );
    assert.equal(updated.profile.snapshot.serverId, 'srv-other');
    assert.equal(updated.profile.updatedAt, 2000);
    assert.equal(updated.store.activeProfileId, a.profile.id);
    store = updated.store;

    const renamed = renameOperatorProfile(store, a.profile.id, 'Bravo', 3000);
    assert.equal(renamed.profile.name, 'Bravo 2');
    store = renamed.store;
    assert.throws(() => renameOperatorProfile(store, a.profile.id, '   '), /must not be empty/);

    const copy = duplicateOperatorProfile(store, a.profile.id, 4000, idFactory);
    assert.equal(copy.profile.name, 'Bravo 2 copy');
    assert.equal(copy.profile.autoLoadForServerId, null);
    assert.equal(copy.store.defaultProfileId, a.profile.id);
    assert.notEqual(copy.profile.id, a.profile.id);
    assert.deepEqual(copy.profile.snapshot, renamed.profile.snapshot);
  });

  it('delete clears active/default; auto-load is one profile per server', () => {
    let store = emptyOperatorProfilesStore();
    const a = createOperatorProfile(store, 'Alpha', snapshot(), 1000, idFactory);
    store = a.store;
    const b = createOperatorProfile(store, 'Bravo', snapshot(), 1000, idFactory);
    store = b.store;
    store = setDefaultOperatorProfile(store, b.profile.id);
    store = setOperatorProfileAutoLoadServer(store, a.profile.id, 'srv-local-sim');
    store = setOperatorProfileAutoLoadServer(store, b.profile.id, 'srv-local-sim');
    // Assigning the server to Bravo cleared it from Alpha.
    assert.equal(
      store.profiles.find((p) => p.id === a.profile.id)?.autoLoadForServerId,
      null
    );
    assert.equal(
      store.profiles.find((p) => p.id === b.profile.id)?.autoLoadForServerId,
      'srv-local-sim'
    );
    assert.throws(
      () => setOperatorProfileAutoLoadServer(store, a.profile.id, 'bad id!'),
      /not a valid server id/
    );

    store = deleteOperatorProfile(store, b.profile.id);
    assert.equal(store.activeProfileId, null);
    assert.equal(store.defaultProfileId, null);
    assert.equal(store.profiles.length, 1);
  });
});

describe('operator profile export/import', () => {
  function twoProfiles(): OperatorProfile[] {
    let store = emptyOperatorProfilesStore();
    const a = createOperatorProfile(store, 'Alpha', snapshot(), 1000, idFactory);
    store = setOperatorProfileAutoLoadServer(a.store, a.profile.id, 'srv-local-sim');
    const b = createOperatorProfile(store, 'Bravo', snapshot({ serverId: null }), 1001, idFactory);
    return [store.profiles[0], b.profile];
  }

  it('export/import round-trips profiles including auto-load', () => {
    const profiles = twoProfiles();
    const text = exportOperatorProfiles(profiles, new Date('2026-12-08T00:00:00Z'));
    const parsed = JSON.parse(text) as Record<string, unknown>;
    assert.equal(parsed.kind, 'linesman-operator-profiles');
    assert.equal(parsed.version, 1);
    assert.equal(parsed.exportedAt, '2026-12-08T00:00:00.000Z');

    const imported = parseOperatorProfilesImport(text, DEFAULTS, 5000, idFactory);
    assert.equal(imported.length, 2);
    assert.deepEqual(
      imported.map((p) => p.name),
      ['Alpha', 'Bravo']
    );
    assert.equal(imported[0].autoLoadForServerId, 'srv-local-sim');
    assert.deepEqual(imported[0].snapshot, profiles[0].snapshot);
    assert.equal(imported[1].snapshot.serverId, null);
  });

  it('rejects oversized, malformed, wrong-kind and wrong-version files', () => {
    assert.throws(
      () => parseOperatorProfilesImport('x'.repeat(2 * 1024 * 1024 + 1), DEFAULTS),
      /too large/
    );
    assert.throws(() => parseOperatorProfilesImport('not json', DEFAULTS), /not valid JSON/);
    assert.throws(
      () => parseOperatorProfilesImport('{"kind":"other","version":1,"profiles":[]}', DEFAULTS),
      /not a Linesman operator profiles export/
    );
    assert.throws(
      () =>
        parseOperatorProfilesImport(
          '{"kind":"linesman-operator-profiles","version":2,"profiles":[{}]}',
          DEFAULTS
        ),
      /Unsupported.*version: 2/
    );
    assert.throws(
      () =>
        parseOperatorProfilesImport(
          '{"kind":"linesman-operator-profiles","version":1,"profiles":[]}',
          DEFAULTS
        ),
      /no operator profiles/
    );
  });

  it('merge renames clashes, assigns new ids, and respects the cap', () => {
    let store = emptyOperatorProfilesStore();
    const existing = createOperatorProfile(store, 'Alpha', snapshot(), 1000, idFactory);
    store = setDefaultOperatorProfile(existing.store, existing.profile.id);

    const imported = parseOperatorProfilesImport(
      exportOperatorProfiles(twoProfiles()),
      DEFAULTS,
      5000,
      idFactory
    );
    const merged = mergeImportedOperatorProfiles(store, imported, idFactory);
    assert.deepEqual(
      merged.profiles.map((p) => p.name),
      ['Alpha', 'Alpha 2', 'Bravo']
    );
    const importedIds = new Set(imported.map((p) => p.id));
    for (const profile of merged.profiles.slice(1)) {
      assert.equal(importedIds.has(profile.id), false);
    }
    // Existing selections untouched.
    assert.equal(merged.activeProfileId, existing.profile.id);
    assert.equal(merged.defaultProfileId, existing.profile.id);

    const full = {
      ...emptyOperatorProfilesStore(),
      profiles: Array.from({ length: MAX_OPERATOR_PROFILES }, (_, i) => ({
        ...existing.profile,
        id: `full-${i}`,
        name: `Full ${i}`,
      })),
    };
    assert.throws(
      () => mergeImportedOperatorProfiles(full, imported, idFactory),
      /limit reached/
    );
  });

  it('replace discards existing profiles and clears selections', () => {
    const imported = parseOperatorProfilesImport(
      exportOperatorProfiles(twoProfiles()),
      DEFAULTS,
      5000,
      idFactory
    );
    const replaced = replaceWithImportedOperatorProfiles(imported);
    assert.deepEqual(
      replaced.profiles.map((p) => p.name),
      ['Alpha', 'Bravo']
    );
    assert.equal(replaced.activeProfileId, null);
    assert.equal(replaced.defaultProfileId, null);
  });
});

describe('operator profile dirty detection', () => {
  const profile: OperatorProfile = {
    id: 'p1',
    name: 'Alpha',
    createdAt: 1000,
    updatedAt: 1000,
    snapshot: createOperatorProfileSnapshot(snapshot()),
  };

  it('identical setup is clean; breach churn and float jitter are clean', () => {
    assert.equal(isOperatorProfileDirty(profile, snapshot()), false);
    // Live breach state differs from the stored (stripped) snapshot.
    const breached = snapshot();
    breached.watchZonesByTheater.caucasus[0].breachedIds = ['red-1', 'red-2'];
    assert.equal(isOperatorProfileDirty(profile, breached), false);
    // Sub-micro-degree viewport jitter from panning/rounding.
    const jittered = snapshot({
      scopeViewport: { centerLat: 42.10000001, centerLon: 41.9, scaleNm: 140.0000001 },
    });
    assert.equal(isOperatorProfileDirty(profile, jittered), false);
  });

  it('empty per-theatre containers equal absent ones (except watch zones)', () => {
    const emptied = snapshot({
      annotationsByTheater: { caucasus: profile.snapshot.annotationsByTheater.caucasus, syria: [] },
      trackTagsByTheater: { caucasus: { 'blue-1': ['cap'] }, syria: {} },
    });
    assert.equal(isOperatorProfileDirty(profile, emptied), false);
    // An explicitly empty watch-zone list (defaults deleted) is a change.
    const zonesDeleted = snapshot({ watchZonesByTheater: { caucasus: [] } });
    assert.equal(isOperatorProfileDirty(profile, zonesDeleted), true);
  });

  it('settings, server, viewport and tag changes are dirty', () => {
    assert.equal(
      isOperatorProfileDirty(
        profile,
        snapshot({ settings: { ...SETTINGS, showTrackLabels: false } })
      ),
      true
    );
    assert.equal(isOperatorProfileDirty(profile, snapshot({ serverId: 'srv-other' })), true);
    assert.equal(
      isOperatorProfileDirty(
        profile,
        snapshot({ scopeViewport: { centerLat: 43, centerLon: 41.9, scaleNm: 140 } })
      ),
      true
    );
    assert.equal(
      isOperatorProfileDirty(profile, snapshot({ typeTags: { 'f-16cm': ['escort'] } })),
      true
    );
    assert.equal(
      isOperatorProfileDirty(profile, snapshot({ groundVisibilityByServer: {} })),
      true
    );
  });

  it('canonical form is key-order independent', () => {
    const a = snapshot();
    const b = snapshot();
    b.typeTags = { 'f-16cm': ['cap'] };
    assert.equal(
      canonicalOperatorProfileSnapshot(a),
      canonicalOperatorProfileSnapshot(b)
    );
  });
});
