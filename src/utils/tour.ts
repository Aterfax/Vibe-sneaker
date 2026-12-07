/**
 * Placement maths for the guided interface tour card. Pure functions so
 * the geometry can be unit-tested without a DOM.
 */

export interface TourRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TourViewport {
  width: number;
  height: number;
}

export interface TourCardSize {
  width: number;
  height: number;
}

export type TourPlacement = 'below' | 'above' | 'right' | 'left' | 'center' | 'overlay';

export interface TourCardPosition {
  left: number;
  top: number;
  placement: TourPlacement;
}

const MARGIN = 16;
const GAP = 14;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Position the tour card next to the highlighted element. Picks the side
 * with the most room that fits the card; targets that fill most of the
 * viewport (the scope, roster and threat views) get the card overlaid at
 * the bottom instead, and a missing target centres the card.
 */
export function placeTourCard(
  target: TourRect | null,
  viewport: TourViewport,
  card: TourCardSize
): TourCardPosition {
  const maxLeft = Math.max(MARGIN, viewport.width - card.width - MARGIN);
  const maxTop = Math.max(MARGIN, viewport.height - card.height - MARGIN);

  if (!target || target.width <= 0 || target.height <= 0) {
    return {
      left: clamp((viewport.width - card.width) / 2, MARGIN, maxLeft),
      top: clamp((viewport.height - card.height) / 2, MARGIN, maxTop),
      placement: 'center',
    };
  }

  const right = target.left + target.width;
  const bottom = target.top + target.height;

  if (target.width > viewport.width * 0.55 && target.height > viewport.height * 0.55) {
    return {
      left: clamp((viewport.width - card.width) / 2, MARGIN, maxLeft),
      top: maxTop,
      placement: 'overlay',
    };
  }

  const space = {
    below: viewport.height - bottom - GAP - MARGIN,
    above: target.top - GAP - MARGIN,
    right: viewport.width - right - GAP - MARGIN,
    left: target.left - GAP - MARGIN,
  };

  const candidates: { placement: TourPlacement; fits: boolean; room: number }[] = [
    { placement: 'below', fits: space.below >= card.height, room: space.below },
    { placement: 'above', fits: space.above >= card.height, room: space.above },
    { placement: 'right', fits: space.right >= card.width, room: space.right },
    { placement: 'left', fits: space.left >= card.width, room: space.left },
  ];
  const fitting = candidates.filter((c) => c.fits);
  // Preference order (below, above, right, left) among sides that fit;
  // if none fit, fall back to the side with the most room and clamp.
  const chosen =
    fitting[0] ??
    candidates.reduce((best, c) => (c.room > best.room ? c : best));

  switch (chosen.placement) {
    case 'below':
      return {
        left: clamp(target.left, MARGIN, maxLeft),
        top: clamp(bottom + GAP, MARGIN, maxTop),
        placement: 'below',
      };
    case 'above':
      return {
        left: clamp(target.left, MARGIN, maxLeft),
        top: clamp(target.top - GAP - card.height, MARGIN, maxTop),
        placement: 'above',
      };
    case 'right':
      return {
        left: clamp(right + GAP, MARGIN, maxLeft),
        top: clamp(target.top, MARGIN, maxTop),
        placement: 'right',
      };
    case 'left':
      return {
        left: clamp(target.left - GAP - card.width, MARGIN, maxLeft),
        top: clamp(target.top, MARGIN, maxTop),
        placement: 'left',
      };
    default:
      return { left: MARGIN, top: maxTop, placement: 'overlay' };
  }
}
