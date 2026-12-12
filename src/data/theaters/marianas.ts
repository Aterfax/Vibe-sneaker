import { TheaterData } from '../../types/gci';

export const MarianasTheater: TheaterData = {
  id: 'marianas',
  name: 'Marianas',
  regionLabel: 'Mariana Islands, Western Pacific',
  centerLat: 16.21,
  centerLon: 145.4,
  defaultScaleNmPerScreen: 200,
  magneticVarDeg: 0,
  bullseye: { name: 'BULLSEYE', lat: 16.21, lon: 145.4 },
  // Map extent rectangle(s), ported from sneaker; source: DMS corner coords in map_sizes.txt.
  extents: [
    { minLat: 10.739167, maxLat: 22.220833, minLon: 136.973333, maxLon: 152.123889 },
  ],
  coastlines: [],
  ridges: [],
  airways: [],
  airbases: [
    { id: 'ab-rota-intl', name: "Rota Intl", icao: '', coalition: 'NEUTRAL', lat: 14.1749, lon: 145.2325, elevationFt: 569, runwayHdg: 92 },
    { id: 'ab-saipan-intl', name: "Saipan Intl", icao: '', coalition: 'NEUTRAL', lat: 15.1151, lon: 145.7188, elevationFt: 213, runwayHdg: 68 },
    { id: 'ab-tinian-intl', name: "Tinian Intl", icao: '', coalition: 'NEUTRAL', lat: 14.9974, lon: 145.6083, elevationFt: 240, runwayHdg: 79 },
    { id: 'ab-antonio-b-won-pat-intl', name: "Antonio B. Won Pat Intl", icao: '', coalition: 'NEUTRAL', lat: 13.4796, lon: 144.7848, elevationFt: 255, runwayHdg: 65 },
    { id: 'ab-olf-orote', name: "Olf Orote", icao: '', coalition: 'NEUTRAL', lat: 13.4398, lon: 144.6468, elevationFt: 94, runwayHdg: 67 },
    { id: 'ab-andersen-afb', name: "Andersen AFB", icao: '', coalition: 'NEUTRAL', lat: 13.576, lon: 144.9175, elevationFt: 546, runwayHdg: 66 },
    { id: 'ab-pagan-airstrip', name: "Pagan Airstrip", icao: '', coalition: 'NEUTRAL', lat: 18.1242, lon: 145.7611, elevationFt: 50, runwayHdg: 111 },
    { id: 'ab-north-west-field', name: "North West Field", icao: '', coalition: 'NEUTRAL', lat: 13.6253, lon: 144.8584, elevationFt: 0, runwayHdg: 0 },
  ],
  initialWatchZones: [],
  initialTracks: [],
};
