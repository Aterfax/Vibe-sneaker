import { RadarTrack } from '../types/gci';
import { distanceNm, normalizeAngle } from './geo';

export interface PictureGroup {
  /** Member tracks, nearest to bullseye first. */
  members: RadarTrack[];
  /** Lead (nearest-to-bullseye) member, used for the group call. */
  lead: RadarTrack;
  centroidLat: number;
  centroidLon: number;
  /** Bullseye range of the lead member, NM. Groups are ordered by this. */
  rangeToBullseyeNm: number;
  /** Total aircraft, summing per-track groupSize where present. */
  strength: number;
  /** Speed-weighted mean heading of the group, degrees true. */
  headingDeg: number;
  minAltitudeFt: number;
  maxAltitudeFt: number;
}

/** Aircraft within this distance of a group centroid are called as one group. */
export const PICTURE_GROUP_RADIUS_NM = 15;

/**
 * Cluster hostile air tracks into picture groups.
 *
 * Leader clustering: tracks are considered nearest-to-bullseye first and
 * join the first existing group whose centroid is within
 * PICTURE_GROUP_RADIUS_NM, otherwise they lead a new group. Groups come
 * back ordered by threat proximity (lead range to bullseye, nearest first),
 * so the first group is the lead group for the picture call.
 */
export function clusterPictureGroups(
  tracks: RadarTrack[],
  bullseye: { lat: number; lon: number },
  groupRadiusNm: number = PICTURE_GROUP_RADIUS_NM
): PictureGroup[] {
  const redAir = tracks
    .filter((t) => t.coalition === 'RED' && t.domain === 'AIR')
    .map((t) => ({ track: t, range: distanceNm(bullseye.lat, bullseye.lon, t.lat, t.lon) }))
    .sort((a, b) => a.range - b.range || a.track.id.localeCompare(b.track.id));

  const groups: { members: RadarTrack[]; centroidLat: number; centroidLon: number }[] = [];
  for (const { track } of redAir) {
    const home = groups.find(
      (g) => distanceNm(g.centroidLat, g.centroidLon, track.lat, track.lon) <= groupRadiusNm
    );
    if (home) {
      home.members.push(track);
      const n = home.members.length;
      home.centroidLat += (track.lat - home.centroidLat) / n;
      home.centroidLon += (track.lon - home.centroidLon) / n;
    } else {
      groups.push({ members: [track], centroidLat: track.lat, centroidLon: track.lon });
    }
  }

  return groups
    .map((g) => {
      let vx = 0;
      let vy = 0;
      for (const m of g.members) {
        const rad = (m.headingDeg * Math.PI) / 180;
        const w = Math.max(m.speedKt, 1);
        vx += w * Math.sin(rad);
        vy += w * Math.cos(rad);
      }
      const lead = g.members[0];
      return {
        members: g.members,
        lead,
        centroidLat: g.centroidLat,
        centroidLon: g.centroidLon,
        rangeToBullseyeNm: distanceNm(bullseye.lat, bullseye.lon, lead.lat, lead.lon),
        strength: g.members.reduce((acc, m) => acc + Math.max(1, m.groupSize ?? 1), 0),
        headingDeg:
          vx === 0 && vy === 0
            ? lead.headingDeg
            : normalizeAngle((Math.atan2(vx, vy) * 180) / Math.PI),
        minAltitudeFt: Math.min(...g.members.map((m) => m.altitudeFt)),
        maxAltitudeFt: Math.max(...g.members.map((m) => m.altitudeFt)),
      };
    })
    .sort(
      (a, b) =>
        a.rangeToBullseyeNm - b.rangeToBullseyeNm || b.strength - a.strength
    );
}
