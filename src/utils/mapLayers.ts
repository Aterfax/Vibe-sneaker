import { MapLayerId, ScopeTheme } from '../types/gci';

export interface MapLayerDefinition {
  id: MapLayerId;
  label: string;
  shortLabel: string;
  shade: 'dark' | 'light' | 'theme';
  urlTemplate: string | null;
  attribution: string;
  description: string;
  swatchBg: string;
}

export const MAP_LAYERS: MapLayerDefinition[] = [
  {
    id: 'esri-dark-gray',
    label: 'ESRI Dark Gray Canvas',
    shortLabel: 'ESRI Dark',
    shade: 'dark',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, HERE, Garmin, OpenStreetMap',
    description: 'Low-clutter dark tactical basemap for high track contrast',
    swatchBg: '#1E242B',
  },
  {
    id: 'esri-imagery',
    label: 'ESRI World Imagery',
    shortLabel: 'ESRI Satellite',
    shade: 'dark',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, Maxar, Earthstar Geographics',
    description: 'High-resolution satellite imagery with dark haloed symbology',
    swatchBg: '#233529',
  },
  {
    id: 'esri-topo',
    label: 'ESRI World Topographic',
    shortLabel: 'ESRI Topo',
    shade: 'light',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, HERE, Garmin, USGS',
    description: 'Light shaded relief, elevation contours, and terrain features',
    swatchBg: '#D8E4D2',
  },
  {
    id: 'esri-light-gray',
    label: 'ESRI Light Gray Canvas',
    shortLabel: 'ESRI Light',
    shade: 'light',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, HERE, Garmin, OpenStreetMap',
    description: 'Clean light neutral canvas tuned for bright daylight rooms',
    swatchBg: '#E4E7EB',
  },
  {
    id: 'esri-streets',
    label: 'ESRI World Street Map',
    shortLabel: 'ESRI Streets',
    shade: 'light',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, HERE, Garmin, OpenStreetMap',
    description: 'Detailed transport corridors, airfields, and urban boundaries',
    swatchBg: '#EFECE3',
  },
  {
    id: 'esri-relief',
    label: 'ESRI Shaded Relief',
    shortLabel: 'ESRI Relief',
    shade: 'light',
    urlTemplate:
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Shaded_Relief/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Esri, USGS, NOAA',
    description: 'Physical terrain hillshade ideal for ridge masking analysis',
    swatchBg: '#D3D9CE',
  },
  {
    id: 'maplibre-3d',
    label: '3D Terrain (MapLibre GL)',
    shortLabel: '3D Terrain',
    shade: 'dark',
    urlTemplate: null,
    attribution: 'Esri, Maxar, Earthstar Geographics | Terrain: AWS Terrain Tiles',
    description: 'Pitched 3D terrain view with tracks at altitude and ground stalks',
    swatchBg: '#16283F',
  },
  {
    id: 'vector-radar',
    label: 'Tactical Vector Scope',
    shortLabel: 'Vector Only',
    shade: 'theme',
    urlTemplate: null,
    attribution: 'Client Vector Overlay',
    description: 'Pure radar scope without external map tiles',
    swatchBg: '#070B11',
  },
];

export function getMapLayerDef(id: MapLayerId): MapLayerDefinition {
  return MAP_LAYERS.find((l) => l.id === id) ?? MAP_LAYERS[0];
}

export function isLightMapSurface(theme: ScopeTheme, mapLayer: MapLayerId): boolean {
  const def = getMapLayerDef(mapLayer);
  if (def.shade === 'light') return true;
  if (def.shade === 'dark') return false;
  return theme === 'daylight';
}

export interface ScopePalette {
  isLightSurface: boolean;
  bg: string;
  tileVeil: string;
  grid: string;
  gridStrong: string;
  coastStroke: string;
  ridgeStroke: string;
  airwayStroke: string;
  bullseye: string;
  /** DCS World BLUFOR / Friendly Blue */
  blue: string;
  blueRingStroke: string;
  blueDetStroke: string;
  blueRingFill: string;
  /** DCS World REDFOR / Hostile Red */
  red: string;
  redRingStroke: string;
  redDetStroke: string;
  redRingFill: string;
  /** Neutral Green */
  neutral: string;
  halo: string;
  text: string;
  textMuted: string;
  labelBg: string;
  labelBorder: string;
  braa: string;
  watchOk: string;
  watchAlert: string;
}

export function getScopePalette(theme: ScopeTheme, mapLayer: MapLayerId): ScopePalette {
  const lightSurface = isLightMapSurface(theme, mapLayer);
  const hasTiles = mapLayer !== 'vector-radar';

  if (lightSurface) {
    return {
      isLightSurface: true,
      bg: '#EEF2F6',
      tileVeil: hasTiles ? 'rgba(248, 250, 252, 0.14)' : 'rgba(248, 250, 252, 0)',
      grid: hasTiles ? 'rgba(15, 23, 42, 0.15)' : 'rgba(15, 23, 42, 0.08)',
      gridStrong: hasTiles ? 'rgba(15, 23, 42, 0.34)' : 'rgba(15, 23, 42, 0.22)',
      coastStroke: hasTiles ? 'rgba(15, 23, 42, 0.35)' : 'rgba(71, 85, 105, 0.50)',
      ridgeStroke: hasTiles ? 'rgba(100, 116, 139, 0.45)' : 'rgba(148, 163, 184, 0.55)',
      airwayStroke: hasTiles ? 'rgba(0, 91, 187, 0.30)' : 'rgba(37, 99, 235, 0.22)',
      bullseye: '#0F172A',
      // DCS World BLUFOR Blue (high-contrast Royal Cobalt for light terrain/topo/streets)
      blue: '#005BBB',
      blueRingStroke: 'rgba(0, 91, 187, 0.72)',
      blueDetStroke: 'rgba(0, 91, 187, 0.38)',
      blueRingFill: 'rgba(0, 91, 187, 0.075)',
      // DCS World REDFOR Red (authoritative Crimson for light maps)
      red: '#C8102E',
      redRingStroke: 'rgba(200, 16, 46, 0.75)',
      redDetStroke: 'rgba(200, 16, 46, 0.40)',
      redRingFill: 'rgba(200, 16, 46, 0.08)',
      // DCS World Neutral Green
      neutral: '#15803D',
      halo: 'rgba(255, 255, 255, 0.94)',
      text: '#0F172A',
      textMuted: '#334155',
      labelBg: 'rgba(255, 255, 255, 0.92)',
      labelBorder: 'rgba(15, 23, 42, 0.22)',
      braa: '#B45309',
      watchOk: '#B45309',
      watchAlert: '#C8102E',
    };
  }

  if (theme === 'night-amber') {
    return {
      isLightSurface: false,
      bg: '#090704',
      tileVeil: mapLayer === 'esri-imagery' ? 'rgba(9, 7, 4, 0.28)' : hasTiles ? 'rgba(9, 7, 4, 0.18)' : 'rgba(0,0,0,0)',
      grid: hasTiles ? 'rgba(245, 158, 11, 0.16)' : 'rgba(245, 158, 11, 0.10)',
      gridStrong: hasTiles ? 'rgba(245, 158, 11, 0.34)' : 'rgba(245, 158, 11, 0.24)',
      coastStroke: 'rgba(217, 119, 6, 0.45)',
      ridgeStroke: 'rgba(180, 83, 9, 0.32)',
      airwayStroke: 'rgba(245, 158, 11, 0.22)',
      bullseye: '#FBBF24',
      // Preserve distinct BLUFOR Blue vs REDFOR Red even in Night Amber mode
      blue: '#38BDF8',
      blueRingStroke: 'rgba(56, 189, 248, 0.65)',
      blueDetStroke: 'rgba(56, 189, 248, 0.32)',
      blueRingFill: 'rgba(56, 189, 248, 0.06)',
      red: '#FF4D4D',
      redRingStroke: 'rgba(255, 77, 77, 0.68)',
      redDetStroke: 'rgba(255, 77, 77, 0.35)',
      redRingFill: 'rgba(255, 77, 77, 0.07)',
      neutral: '#34D399',
      halo: 'rgba(6, 5, 3, 0.92)',
      text: '#FEF3C7',
      textMuted: 'rgba(253, 230, 138, 0.80)',
      labelBg: 'rgba(9, 7, 4, 0.88)',
      labelBorder: 'rgba(245, 158, 11, 0.28)',
      braa: '#FBBF24',
      watchOk: '#F59E0B',
      watchAlert: '#FF4D4D',
    };
  }

  // dark-radar + dark ESRI tiles (Dark Gray / World Imagery)
  const isImagery = mapLayer === 'esri-imagery';
  return {
    isLightSurface: false,
    bg: '#070B11',
    tileVeil: isImagery ? 'rgba(6, 10, 16, 0.26)' : hasTiles ? 'rgba(6, 10, 16, 0.12)' : 'rgba(0,0,0,0)',
    grid: hasTiles ? 'rgba(56, 189, 248, 0.15)' : 'rgba(34, 211, 238, 0.08)',
    gridStrong: hasTiles ? 'rgba(56, 189, 248, 0.32)' : 'rgba(34, 211, 238, 0.22)',
    coastStroke: isImagery ? 'rgba(56, 189, 248, 0.42)' : 'rgba(56, 189, 248, 0.34)',
    ridgeStroke: 'rgba(148, 163, 184, 0.34)',
    airwayStroke: 'rgba(56, 189, 248, 0.22)',
    bullseye: '#22D3EE',
    // DCS World BLUFOR Sky/Azure Blue
    blue: '#38BDF8',
    blueRingStroke: 'rgba(56, 189, 248, 0.65)',
    blueDetStroke: 'rgba(56, 189, 248, 0.34)',
    blueRingFill: 'rgba(14, 165, 233, 0.065)',
    // DCS World REDFOR Crimson Red
    red: '#FF4D4D',
    redRingStroke: 'rgba(255, 77, 77, 0.68)',
    redDetStroke: 'rgba(255, 77, 77, 0.35)',
    redRingFill: 'rgba(239, 68, 68, 0.075)',
    // DCS World Neutral Green
    neutral: '#34D399',
    halo: 'rgba(4, 8, 14, 0.92)',
    text: '#F1F5F9',
    textMuted: isImagery ? 'rgba(226, 232, 240, 0.88)' : 'rgba(148, 163, 184, 0.85)',
    labelBg: 'rgba(7, 11, 17, 0.88)',
    labelBorder: 'rgba(148, 163, 184, 0.24)',
    braa: '#FBBF24',
    watchOk: '#F59E0B',
    watchAlert: '#FF4D4D',
  };
}

// Web Mercator (EPSG:3857) projection helpers aligned with ESRI XYZ tile pyramid
const MAX_MERC_LAT = 85.05112878;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function lonToMercX(lon: number): number {
  return (lon + 180) / 360;
}

export function latToMercY(lat: number): number {
  const clamped = Math.max(-MAX_MERC_LAT, Math.min(MAX_MERC_LAT, lat));
  const rad = clamped * DEG2RAD;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

export function mercXToLon(mx: number): number {
  return mx * 360 - 180;
}

export function mercYToLat(my: number): number {
  const n = Math.PI * (1 - 2 * my);
  return Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))) * RAD2DEG;
}
