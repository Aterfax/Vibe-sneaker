import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Annotation } from '../src/types/gci';
import {
  MAX_ANNOTATIONS_PER_THEATER,
  MAX_ANNOTATION_NAME,
  MAX_ANNOTATION_POINTS,
  annotationCentroid,
  annotationsToCsv,
  annotationsToGeoJson,
  annotationsToKml,
  circleAreaNm2,
  circlePolygonPoints,
  newAnnotationId,
  parseAnnotationsFile,
  parseAnnotationsGeoJson,
  parseAnnotationsKml,
  polygonAreaNm2,
  routeLegs,
  sanitizeAnnotation,
  sanitizeAnnotations,
} from '../src/utils/annotations';
import { distanceNm } from '../src/utils/geo';

const sample: Annotation[] = [
  { id: 'mk1', kind: 'MARKPOINT', name: 'IP ALPHA', points: [{ lat: 42.5, lon: 41.25 }] },
  {
    id: 'cz1',
    kind: 'CIRCLE_ZONE',
    name: 'CAP & <HOLD>',
    points: [{ lat: 42, lon: 42 }],
    radiusNm: 25,
  },
  {
    id: 'pz1',
    kind: 'POLYGON_ZONE',
    name: 'KILL BOX',
    points: [
      { lat: 41, lon: 41 },
      { lat: 41, lon: 42 },
      { lat: 42, lon: 42 },
      { lat: 42, lon: 41 },
    ],
  },
  {
    id: 'rt1',
    kind: 'ROUTE',
    name: 'INGRESS',
    points: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 1 },
      { lat: 1, lon: 1 },
    ],
  },
];

test('route legs: known bearings, distances, cumulative, magnetic variation', () => {
  const legs = routeLegs(
    [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 1 },
      { lat: 1, lon: 1 },
    ],
    10
  );
  assert.equal(legs.length, 2);
  // 1 degree at the equator is ~60.04 NM with R = 3440.065 NM.
  assert.ok(Math.abs(legs[0].bearingTrueDeg - 90) < 1e-9);
  assert.ok(Math.abs(legs[0].bearingMagDeg - 80) < 1e-9);
  assert.ok(Math.abs(legs[0].distanceNm - 60.04) < 0.01);
  assert.deepEqual(legs[0].from, { lat: 0, lon: 0 });
  assert.deepEqual(legs[0].to, { lat: 0, lon: 1 });
  assert.ok(Math.abs(legs[1].bearingTrueDeg - 0) < 1e-9);
  assert.ok(Math.abs(legs[1].bearingMagDeg - 350) < 1e-9);
  assert.ok(Math.abs(legs[1].cumulativeNm - 120.08) < 0.02);
  assert.deepEqual(routeLegs([{ lat: 0, lon: 0 }], 0), []);
  assert.deepEqual(routeLegs([], 0), []);
});

test('areas and centroid', () => {
  // 1x1 degree box at the equator: ~60 x 60 NM.
  const box = [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 1 },
    { lat: 1, lon: 1 },
    { lat: 1, lon: 0 },
  ];
  assert.ok(Math.abs(polygonAreaNm2(box) - 3600) < 15, String(polygonAreaNm2(box)));
  // Closed ring and reversed winding give the same area.
  assert.ok(Math.abs(polygonAreaNm2([...box, box[0]]) - polygonAreaNm2(box)) < 1e-9);
  assert.ok(Math.abs(polygonAreaNm2([...box].reverse()) - polygonAreaNm2(box)) < 1e-9);
  assert.equal(polygonAreaNm2(box.slice(0, 2)), 0);
  assert.ok(Math.abs(circleAreaNm2(10) - Math.PI * 100) < 1e-9);
  assert.equal(circleAreaNm2(0), 0);
  assert.equal(circleAreaNm2(Number.NaN), 0);

  assert.deepEqual(annotationCentroid(sample[0]), { lat: 42.5, lon: 41.25 });
  assert.deepEqual(annotationCentroid(sample[1]), { lat: 42, lon: 42 });
  assert.deepEqual(annotationCentroid(sample[2]), { lat: 41.5, lon: 41.5 });
  assert.deepEqual(annotationCentroid(sample[3]), { lat: 1 / 3, lon: 2 / 3 });
});

test('circle polygon ring is closed with every point at the radius', () => {
  const ring = circlePolygonPoints({ lat: 42, lon: 42 }, 60);
  assert.equal(ring.length, 65);
  assert.deepEqual(ring[0], ring[ring.length - 1]);
  assert.ok(Math.abs(ring[0].lat - 43) < 0.01); // starts due north, 60 NM = 1 degree
  for (const point of ring) {
    assert.ok(Math.abs(distanceNm(42, 42, point.lat, point.lon) - 60) < 0.01);
  }
  assert.equal(circlePolygonPoints({ lat: 0, lon: 0 }, 10, 8).length, 9);
});

test('sanitisation rejects unusable input and caps the rest', () => {
  assert.equal(sanitizeAnnotation(null), null);
  assert.equal(sanitizeAnnotation('x'), null);
  assert.equal(
    sanitizeAnnotation({ id: 'a', kind: 'NOPE', points: [{ lat: 0, lon: 0 }] }),
    null
  );
  assert.equal(sanitizeAnnotation({ kind: 'MARKPOINT', points: [{ lat: 0, lon: 0 }] }), null);
  assert.equal(
    sanitizeAnnotation({ id: '  ', kind: 'MARKPOINT', points: [{ lat: 0, lon: 0 }] }),
    null
  );
  // Too few usable points per kind.
  assert.equal(
    sanitizeAnnotation({
      id: 'p',
      kind: 'POLYGON_ZONE',
      points: [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
      ],
    }),
    null
  );
  assert.equal(
    sanitizeAnnotation({ id: 'r', kind: 'ROUTE', points: [{ lat: 0, lon: 0 }] }),
    null
  );
  assert.equal(
    sanitizeAnnotation({ id: 'm', kind: 'MARKPOINT', points: [{ lat: 91, lon: 0 }] }),
    null
  );

  // Invalid points dropped, markpoint keeps only the first, defaults applied.
  const mark = sanitizeAnnotation({
    id: 'm1',
    kind: 'MARKPOINT',
    points: [
      { lat: Number.NaN, lon: 0 },
      { lat: 10, lon: 20 },
      { lat: 30, lon: 40 },
    ],
  });
  assert.deepEqual(mark, {
    id: 'm1',
    kind: 'MARKPOINT',
    name: 'Markpoint',
    points: [{ lat: 10, lon: 20 }],
  });

  // Name trimmed/capped, id capped, radius clamped/defaulted.
  const long = sanitizeAnnotation({
    id: 'x'.repeat(200),
    kind: 'CIRCLE_ZONE',
    name: `  ${'n'.repeat(200)}  `,
    points: [{ lat: 0, lon: 0 }],
    radiusNm: 9999,
  });
  assert.equal(long?.id.length, 80);
  assert.equal(long?.name.length, MAX_ANNOTATION_NAME);
  assert.equal(long?.radiusNm, 500);
  assert.equal(
    sanitizeAnnotation({ id: 'c', kind: 'CIRCLE_ZONE', points: [{ lat: 0, lon: 0 }] })
      ?.radiusNm,
    10
  );
  assert.equal(
    sanitizeAnnotation({
      id: 'c',
      kind: 'CIRCLE_ZONE',
      points: [{ lat: 0, lon: 0 }],
      radiusNm: 0.01,
    })?.radiusNm,
    0.5
  );
  // Radius is not carried on non-circle kinds.
  assert.equal(
    sanitizeAnnotation({
      id: 'r',
      kind: 'ROUTE',
      points: [
        { lat: 0, lon: 0 },
        { lat: 1, lon: 1 },
      ],
      radiusNm: 25,
    })?.radiusNm,
    undefined
  );

  // Points cap.
  const manyPoints = Array.from({ length: 500 }, (_, i) => ({
    lat: (i % 80) - 40,
    lon: (i % 170) - 85,
  }));
  assert.equal(
    sanitizeAnnotation({ id: 'r', kind: 'ROUTE', points: manyPoints })?.points.length,
    MAX_ANNOTATION_POINTS
  );

  // List: non-array, dedupe first-wins, theatre cap.
  assert.deepEqual(sanitizeAnnotations(undefined), []);
  assert.deepEqual(sanitizeAnnotations({}), []);
  const dupes = sanitizeAnnotations([
    { id: 'a', kind: 'MARKPOINT', name: 'First', points: [{ lat: 0, lon: 0 }] },
    { id: 'a', kind: 'MARKPOINT', name: 'Second', points: [{ lat: 1, lon: 1 }] },
    { id: 'b', kind: 'MARKPOINT', points: [{ lat: 2, lon: 2 }] },
    'garbage',
  ]);
  assert.deepEqual(
    dupes.map((a) => a.name),
    ['First', 'Markpoint']
  );
  const flood = Array.from({ length: 500 }, (_, i) => ({
    id: `a${i}`,
    kind: 'MARKPOINT',
    points: [{ lat: 0, lon: 0 }],
  }));
  assert.equal(sanitizeAnnotations(flood).length, MAX_ANNOTATIONS_PER_THEATER);

  assert.notEqual(newAnnotationId(), newAnnotationId());
  assert.ok(newAnnotationId().length > 0);
});

test('GeoJSON export shape', () => {
  const parsed = JSON.parse(annotationsToGeoJson(sample, 'Caucasus'));
  assert.equal(parsed.type, 'FeatureCollection');
  assert.equal(parsed.name, 'Caucasus');
  assert.equal(parsed.features.length, 4);
  const [mark, circle, polygon, route] = parsed.features;

  assert.equal(mark.id, 'mk1');
  assert.equal(mark.properties.linesmanKind, 'MARKPOINT');
  assert.equal(mark.properties.name, 'IP ALPHA');
  assert.deepEqual(mark.geometry, { type: 'Point', coordinates: [41.25, 42.5] });

  assert.equal(circle.properties.linesmanKind, 'CIRCLE_ZONE');
  assert.equal(circle.properties.radiusNm, 25);
  assert.equal(circle.properties.centreLat, 42);
  assert.equal(circle.properties.centreLon, 42);
  assert.equal(circle.geometry.type, 'Polygon');
  const ring = circle.geometry.coordinates[0];
  assert.deepEqual(ring[0], ring[ring.length - 1]);

  assert.equal(polygon.geometry.type, 'Polygon');
  const polyRing = polygon.geometry.coordinates[0];
  assert.equal(polyRing.length, 5); // closed
  assert.deepEqual(polyRing[0], [41, 41]);
  assert.deepEqual(polyRing[4], [41, 41]);

  assert.equal(route.geometry.type, 'LineString');
  assert.deepEqual(route.geometry.coordinates, [
    [0, 0],
    [1, 0],
    [1, 1],
  ]);
  assert.equal(route.properties.legs.length, 2);
  assert.ok(Math.abs(route.properties.legs[0].bearingTrueDeg - 90) < 0.001);
  assert.ok(Math.abs(route.properties.legs[1].cumulativeNm - 120.08) < 0.01);
});

test('KML export shape and XML escaping', () => {
  const kml = annotationsToKml(sample, 'Caucasus & <Beyond>');
  assert.match(kml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(kml, /<name>Caucasus &amp; &lt;Beyond&gt;<\/name>/);
  assert.equal(kml.match(/<Placemark>/g)?.length, 4);
  // Name with XML metacharacters is escaped, never raw.
  assert.match(kml, /<name>CAP &amp; &lt;HOLD&gt;<\/name>/);
  assert.doesNotMatch(kml, /CAP & <HOLD>/);
  assert.match(
    kml,
    /<Data name="linesmanKind"><value>CIRCLE_ZONE<\/value><\/Data>/
  );
  assert.match(kml, /<Data name="radiusNm"><value>25<\/value><\/Data>/);
  assert.match(kml, /<Point><coordinates>41\.25,42\.5,0<\/coordinates><\/Point>/);
  assert.match(kml, /<Polygon><outerBoundaryIs><LinearRing><coordinates>/);
  assert.match(
    kml,
    /<LineString><coordinates>0,0,0 1,0,0 1,1,0<\/coordinates><\/LineString>/
  );
});

test('CSV export: one row per point, leg columns only after first waypoint', () => {
  const csv = annotationsToCsv(sample, { coordinateFormat: 'DDM', magneticVarDeg: 10 });
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(
    lines[0],
    'annotation,kind,point_index,name,lat,lon,coordinates,leg_bearing_deg,leg_distance_nm,cumulative_nm,radius_nm'
  );
  // 1 mark + 1 circle + 4 polygon + 3 route rows.
  assert.equal(lines.length, 1 + 9);

  const circleRow = lines.find((l) => l.startsWith('cz1,'));
  assert.ok(circleRow?.endsWith(',25'), circleRow);
  const markRow = lines.find((l) => l.startsWith('mk1,'));
  assert.match(markRow ?? '', /42\.500000,41\.250000/);
  assert.match(markRow ?? '', /°/); // DDM coordinates column

  const routeRows = lines.filter((l) => l.startsWith('rt1,'));
  assert.equal(routeRows.length, 3);
  // First waypoint: no leg columns (three trailing empties + radius).
  assert.ok(routeRows[0].endsWith(',,,,'), routeRows[0]);
  // Second waypoint: magnetic bearing 090 true - 10 var = 080.
  assert.match(routeRows[1], /,80\.0,60\.04,60\.04,$/);
  assert.match(routeRows[2], /,350\.0,60\.04,120\.08,$/);

  // Names with commas are quoted by buildCsv.
  const commaCsv = annotationsToCsv(
    [{ id: 'x', kind: 'MARKPOINT', name: 'A, B', points: [{ lat: 0, lon: 0 }] }],
    { coordinateFormat: 'DMS', magneticVarDeg: 0 }
  );
  assert.match(commaCsv, /"A, B"/);
});

test('GeoJSON and KML round-trip preserve kind, name, points, circle exactly', () => {
  for (const imported of [
    parseAnnotationsGeoJson(annotationsToGeoJson(sample, 'Caucasus')),
    parseAnnotationsKml(annotationsToKml(sample, 'Caucasus')),
  ]) {
    assert.equal(imported.length, sample.length);
    for (let i = 0; i < sample.length; i++) {
      assert.equal(imported[i].id, sample[i].id);
      assert.equal(imported[i].kind, sample[i].kind);
      assert.equal(imported[i].name, sample[i].name);
      assert.deepEqual(imported[i].points, sample[i].points);
      assert.equal(imported[i].radiusNm, sample[i].radiusNm);
    }
  }
});

test('GeoJSON import of foreign shapes', () => {
  const foreign = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { title: 'Foreign Mark' },
        geometry: { type: 'Point', coordinates: [44, 41] },
      },
      {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: [
            [44, 41],
            [45, 42],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { name: 'Zone' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [44, 41],
              [45, 41],
              [45, 42],
              [44, 41],
            ],
          ],
        },
      },
      // Unsupported geometry is skipped, not fatal.
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'MultiPoint', coordinates: [[44, 41]] },
      },
    ],
  });
  const imported = parseAnnotationsGeoJson(foreign);
  assert.deepEqual(
    imported.map((a) => a.kind),
    ['MARKPOINT', 'ROUTE', 'POLYGON_ZONE']
  );
  assert.equal(imported[0].name, 'Foreign Mark');
  assert.deepEqual(imported[0].points, [{ lat: 41, lon: 44 }]);
  assert.equal(imported[1].name, 'Route'); // defaulted
  assert.equal(imported[2].points.length, 3); // closing point stripped
  assert.ok(imported.every((a) => a.id.length > 0));
  assert.equal(new Set(imported.map((a) => a.id)).size, 3);

  // Bare geometry and single Feature.
  assert.equal(
    parseAnnotationsGeoJson('{"type":"Point","coordinates":[44,41]}')[0].kind,
    'MARKPOINT'
  );
  assert.equal(
    parseAnnotationsGeoJson(
      '{"type":"Feature","properties":{"name":"Solo"},"geometry":{"type":"Point","coordinates":[44,41]}}'
    )[0].name,
    'Solo'
  );

  // Circle declared only by linesmanKind + radius: centre from ring centroid.
  const ring = circlePolygonPoints({ lat: 42, lon: 42 }, 30).map((p) => [p.lon, p.lat]);
  const circle = parseAnnotationsGeoJson(
    JSON.stringify({
      type: 'Feature',
      properties: { linesmanKind: 'CIRCLE_ZONE', radiusNm: 30, name: 'CAP' },
      geometry: { type: 'Polygon', coordinates: [ring] },
    })
  )[0];
  assert.equal(circle.kind, 'CIRCLE_ZONE');
  assert.equal(circle.radiusNm, 30);
  assert.ok(Math.abs(circle.points[0].lat - 42) < 0.01);
  assert.ok(Math.abs(circle.points[0].lon - 42) < 0.01);

  // Duplicate ids on import: both kept, second gets a fresh id.
  const dupes = parseAnnotationsGeoJson(
    JSON.stringify({
      type: 'FeatureCollection',
      features: [0, 1].map(() => ({
        type: 'Feature',
        id: 'same',
        properties: {},
        geometry: { type: 'Point', coordinates: [44, 41] },
      })),
    })
  );
  assert.equal(dupes.length, 2);
  assert.equal(dupes[0].id, 'same');
  assert.notEqual(dupes[1].id, 'same');
});

test('KML import of foreign placemarks, entities unescaped', () => {
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Placemark><name>Tom &amp; Jerry &lt;CAP&gt;</name>
<Point><coordinates>44.5,41.5,100</coordinates></Point></Placemark>
<Placemark><name>Route &#8212; north</name>
<LineString><coordinates>44,41,0 45,42,0</coordinates></LineString></Placemark>
<Placemark><Polygon><outerBoundaryIs><LinearRing>
<coordinates>44,41,0 45,41,0 45,42,0 44,41,0</coordinates>
</LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>No geometry</name></Placemark>
</Document></kml>`;
  const imported = parseAnnotationsKml(kml);
  assert.deepEqual(
    imported.map((a) => a.kind),
    ['MARKPOINT', 'ROUTE', 'POLYGON_ZONE']
  );
  assert.equal(imported[0].name, 'Tom & Jerry <CAP>');
  assert.deepEqual(imported[0].points, [{ lat: 41.5, lon: 44.5 }]);
  assert.equal(imported[1].name, 'Route — north');
  assert.equal(imported[2].name, 'Polygon Zone');
  assert.equal(imported[2].points.length, 3);
});

test('malformed and oversize imports throw clear errors', () => {
  assert.throws(() => parseAnnotationsGeoJson('{oops'), /Invalid GeoJSON/);
  assert.throws(() => parseAnnotationsGeoJson('{"type":"Banana"}'), /Invalid GeoJSON/);
  assert.throws(
    () => parseAnnotationsGeoJson('{"type":"FeatureCollection"}'),
    /Invalid GeoJSON/
  );
  assert.throws(() => parseAnnotationsGeoJson(''), /Invalid GeoJSON/);
  assert.throws(
    () => parseAnnotationsGeoJson(' '.repeat(2 * 1024 * 1024 + 1)),
    /2 MB/
  );
  assert.throws(() => parseAnnotationsKml('hello world'), /Invalid KML/);
  assert.throws(
    () => parseAnnotationsKml('<kml><Placemark><name>unclosed'),
    /Invalid KML/
  );
  assert.throws(() => parseAnnotationsKml(''), /Invalid KML/);
  assert.throws(
    () => parseAnnotationsKml(`<kml>${' '.repeat(2 * 1024 * 1024)}</kml>`),
    /2 MB/
  );
  // Valid but empty documents import as an empty list.
  assert.deepEqual(
    parseAnnotationsGeoJson('{"type":"FeatureCollection","features":[]}'),
    []
  );
  assert.deepEqual(parseAnnotationsKml('<kml><Document></Document></kml>'), []);
});

test('parseAnnotationsFile dispatches by extension then content', () => {
  const geojson = annotationsToGeoJson(sample);
  const kml = annotationsToKml(sample);
  assert.equal(parseAnnotationsFile(geojson, 'plan.geojson').length, 4);
  assert.equal(parseAnnotationsFile(geojson, 'plan.json').length, 4);
  assert.equal(parseAnnotationsFile(kml, 'plan.kml').length, 4);
  assert.equal(parseAnnotationsFile(geojson).length, 4);
  assert.equal(parseAnnotationsFile(kml).length, 4);
  assert.equal(parseAnnotationsFile(kml, 'plan.txt').length, 4);
  assert.throws(() => parseAnnotationsFile('a,b,c', 'plan.csv'), /export-only/);
  assert.throws(() => parseAnnotationsFile('zipbytes', 'plan.kmz'), /KMZ/);
  assert.throws(() => parseAnnotationsFile('???'), /could not recognise/);
});
