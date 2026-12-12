import { TheaterData } from '../../types/gci';

export const MarianasWWIITheater: TheaterData = {
  id: 'marianas-wwii',
  name: 'Marianas WWII',
  regionLabel: 'Mariana Islands, Western Pacific (WWII)',
  centerLat: 15.01,
  centerLon: 145.48,
  defaultScaleNmPerScreen: 200,
  magneticVarDeg: 0,
  bullseye: { name: 'BULLSEYE', lat: 15.01, lon: 145.48 },
  // Map extent rectangle(s), ported from sneaker; source: airbase footprint (no detection branch in sneaker).
  extents: [
    { minLat: 13.4398, maxLat: 18.1244, minLon: 144.6336, maxLon: 145.8092 },
  ],
  coastlines: [],
  ridges: [],
  airways: [],
  airbases: [
    { id: 'ab-agana', name: "Agana", icao: '', coalition: 'NEUTRAL', lat: 13.4806, lon: 144.7838, elevationFt: 258, runwayHdg: 69 },
    { id: 'ab-orote', name: "Orote", icao: '', coalition: 'NEUTRAL', lat: 13.4398, lon: 144.6336, elevationFt: 82, runwayHdg: 112 },
    { id: 'ab-airfield-3', name: "Airfield 3", icao: '', coalition: 'NEUTRAL', lat: 15.0687, lon: 145.6313, elevationFt: 85, runwayHdg: 97 },
    { id: 'ab-charon-kanoa', name: "Charon Kanoa", icao: '', coalition: 'NEUTRAL', lat: 15.1564, lon: 145.7028, elevationFt: 11, runwayHdg: 34 },
    { id: 'ab-gurguan-point', name: "Gurguan Point", icao: '', coalition: 'NEUTRAL', lat: 15.0022, lon: 145.5943, elevationFt: 280, runwayHdg: 91 },
    { id: 'ab-isley', name: "Isley", icao: '', coalition: 'NEUTRAL', lat: 15.12, lon: 145.7224, elevationFt: 191, runwayHdg: 92 },
    { id: 'ab-kagman', name: "Kagman", icao: '', coalition: 'NEUTRAL', lat: 15.168, lon: 145.7688, elevationFt: 230, runwayHdg: 91 },
    { id: 'ab-marpi', name: "Marpi", icao: '', coalition: 'NEUTRAL', lat: 15.2834, lon: 145.8092, elevationFt: 148, runwayHdg: 113 },
    { id: 'ab-rota', name: "Rota", icao: '', coalition: 'NEUTRAL', lat: 14.1749, lon: 145.2373, elevationFt: 595, runwayHdg: 92 },
    { id: 'ab-ushi', name: "Ushi", icao: '', coalition: 'NEUTRAL', lat: 15.0788, lon: 145.6321, elevationFt: 83, runwayHdg: 95 },
    { id: 'ab-pagan', name: "Pagan", icao: '', coalition: 'NEUTRAL', lat: 18.1244, lon: 145.762, elevationFt: 49, runwayHdg: 102 },
  ],
  initialWatchZones: [],
  initialTracks: [],
};
