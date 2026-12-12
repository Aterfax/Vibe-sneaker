import { TheaterData } from '../../types/gci';
import { CaucasusTheater } from './caucasus';
import { PersianGulfTheater } from './persian-gulf';
import { SyriaTheater } from './syria';
import { AfghanistanTheater } from './afghanistan';
import { FalklandsTheater } from './falklands';
import { GermanyTheater } from './germany';
import { IraqTheater } from './iraq';
import { KolaTheater } from './kola';
import { MarianasTheater } from './marianas';
import { MarianasWWIITheater } from './marianas-wwii';
import { NevadaTheater } from './nevada';
import { NormandyTheater } from './normandy';
import { SinaiTheater } from './sinai';
import { TheChannelTheater } from './the-channel';

/**
 * All DCS theatres, one file per theatre in this directory. The first
 * three carry hand-authored local-simulation traffic and watch zones;
 * the rest are factual DCS theatre data (centre, bullseye, magnetic
 * variation, airbases with NEUTRAL coalition as ownership is
 * mission-dependent) so live servers and imported recordings on any
 * DCS map centre correctly. Magnetic variation is east-positive.
 */
export const THEATERS: TheaterData[] = [
  CaucasusTheater,
  PersianGulfTheater,
  SyriaTheater,
  AfghanistanTheater,
  FalklandsTheater,
  GermanyTheater,
  IraqTheater,
  KolaTheater,
  MarianasTheater,
  MarianasWWIITheater,
  NevadaTheater,
  NormandyTheater,
  SinaiTheater,
  TheChannelTheater,
];

/** Explorer-only fused view of every theatre at once. Deliberately not
 * part of THEATERS: a feed/roster theatreId must always name one real
 * DCS map, so 'all' must never resolve as a scope theatre. */
export const ALL_THEATRES_ID = 'all';

/**
 * Every theatre's map data fused into one synthetic theatre for the Map
 * Explorer. Airbase ids are namespaced by home theatre (overlapping
 * theatres such as Normandy/The Channel and Syria/Sinai share ids) and
 * each copy carries its home theatre for list/details/BRAA. Centre and
 * default scale frame the union of the theatre extent rectangles
 * (lat -56.4..73.0, lon -120.0..152.1; centre is the Mercator
 * midpoint) on a typical canvas; MAX_SCALE_NM leaves headroom to zoom
 * further back on wide/short viewports. There is no single bullseye or
 * magnetic variation across theatres, so the explorer hides the
 * bullseye grid in this view and details use the selected airbase's
 * home theatre.
 */
export const AllTheatresTheater: TheaterData = {
  id: ALL_THEATRES_ID,
  name: 'All theatres',
  regionLabel: 'Every DCS theatre fused into one view',
  centerLat: 19.7,
  centerLon: 16.1,
  defaultScaleNmPerScreen: 16500,
  magneticVarDeg: 0,
  bullseye: { name: 'ALL THEATRES', lat: 19.7, lon: 16.1 },
  extents: THEATERS.flatMap((t) =>
    t.extents.map((e) => ({ ...e, name: t.name }))
  ),
  coastlines: THEATERS.flatMap((t) => t.coastlines),
  ridges: THEATERS.flatMap((t) => t.ridges),
  airways: THEATERS.flatMap((t) => t.airways),
  airbases: THEATERS.flatMap((t) =>
    t.airbases.map((ab) => ({
      ...ab,
      id: `${t.id}:${ab.id}`,
      theaterId: t.id,
      theaterName: t.name,
    }))
  ),
  initialTracks: [],
  initialWatchZones: THEATERS.flatMap((t) => t.initialWatchZones),
};

/** Theatre choices offered by the Map Explorer: fused view first. */
export const EXPLORER_THEATERS: TheaterData[] = [AllTheatresTheater, ...THEATERS];

/** Resolve an explorer theatre id, falling back to the first real theatre. */
export function explorerTheaterById(id: string): TheaterData {
  return EXPLORER_THEATERS.find((t) => t.id === id) ?? THEATERS[0];
}
