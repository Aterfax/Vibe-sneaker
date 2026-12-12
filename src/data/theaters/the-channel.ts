import { TheaterData } from '../../types/gci';

export const TheChannelTheater: TheaterData = {
  id: 'the-channel',
  name: 'The Channel',
  regionLabel: 'English Channel & Northern France',
  centerLat: 50.52,
  centerLon: 1.35,
  defaultScaleNmPerScreen: 175,
  magneticVarDeg: 1,
  bullseye: { name: 'BULLSEYE', lat: 50.52, lon: 1.35 },
  // Map extent rectangle(s), ported from sneaker; source: DMS corner coords in map_sizes.txt.
  extents: [
    { minLat: 49.716667, maxLat: 51.516111, minLon: -0.088056, maxLon: 3.421389 },
  ],
  coastlines: [],
  ridges: [],
  airways: [],
  airbases: [
    { id: 'ab-abbeville-drucat', name: "Abbeville Drucat", icao: '', coalition: 'NEUTRAL', lat: 50.1495, lon: 1.8363, elevationFt: 184, runwayHdg: 23 },
    { id: 'ab-merville-calonne', name: "Merville Calonne", icao: '', coalition: 'NEUTRAL', lat: 50.6153, lon: 2.6433, elevationFt: 52, runwayHdg: 139 },
    { id: 'ab-saint-omer-longuenesse', name: "Saint Omer Longuenesse", icao: '', coalition: 'NEUTRAL', lat: 50.7288, lon: 2.2276, elevationFt: 220, runwayHdg: 87 },
    { id: 'ab-dunkirk-mardyck', name: "Dunkirk Mardyck", icao: '', coalition: 'NEUTRAL', lat: 51.0295, lon: 2.2484, elevationFt: 16, runwayHdg: 81 },
    { id: 'ab-manston', name: "Manston", icao: '', coalition: 'NEUTRAL', lat: 51.3445, lon: 1.328, elevationFt: 161, runwayHdg: 102 },
    { id: 'ab-hawkinge', name: "Hawkinge", icao: '', coalition: 'NEUTRAL', lat: 51.1151, lon: 1.1606, elevationFt: 525, runwayHdg: 0 },
    { id: 'ab-lympne', name: "Lympne", icao: '', coalition: 'NEUTRAL', lat: 51.0837, lon: 1.0124, elevationFt: 351, runwayHdg: 134 },
    { id: 'ab-detling', name: "Detling", icao: '', coalition: 'NEUTRAL', lat: 51.3082, lon: 0.6055, elevationFt: 623, runwayHdg: 47 },
    { id: 'ab-eastchurch', name: "Eastchurch", icao: '', coalition: 'NEUTRAL', lat: 51.3908, lon: 0.8404, elevationFt: 40, runwayHdg: 97 },
    { id: 'ab-high-halden', name: "High Halden", icao: '', coalition: 'NEUTRAL', lat: 51.1227, lon: 0.6873, elevationFt: 105, runwayHdg: 102 },
    { id: 'ab-headcorn', name: "Headcorn", icao: '', coalition: 'NEUTRAL', lat: 51.1829, lon: 0.6815, elevationFt: 115, runwayHdg: 93 },
    { id: 'ab-biggin-hill', name: "Biggin Hill", icao: '', coalition: 'NEUTRAL', lat: 51.3284, lon: 0.0345, elevationFt: 553, runwayHdg: 28 },
  ],
  initialWatchZones: [],
  initialTracks: [],
};
