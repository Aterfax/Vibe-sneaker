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
