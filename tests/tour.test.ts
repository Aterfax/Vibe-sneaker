import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { placeTourCard } from '../src/utils/tour.ts';

const viewport = { width: 1680, height: 1050 };
const card = { width: 380, height: 280 };

describe('placeTourCard', () => {
  test('centres the card when there is no target', () => {
    const pos = placeTourCard(null, viewport, card);
    assert.equal(pos.placement, 'center');
    assert.equal(pos.left, (viewport.width - card.width) / 2);
    assert.equal(pos.top, (viewport.height - card.height) / 2);
  });

  test('places the card below a top-of-screen target', () => {
    const pos = placeTourCard({ left: 20, top: 60, width: 300, height: 32 }, viewport, card);
    assert.equal(pos.placement, 'below');
    assert.equal(pos.top, 60 + 32 + 14);
    assert.equal(pos.left, 20);
  });

  test('places the card right of a tall left panel', () => {
    const pos = placeTourCard({ left: 0, top: 120, width: 288, height: 900 }, viewport, card);
    assert.equal(pos.placement, 'right');
    assert.equal(pos.left, 288 + 14);
  });

  test('places the card left of a tall right panel', () => {
    const pos = placeTourCard(
      { left: 1340, top: 120, width: 340, height: 900 },
      viewport,
      card
    );
    assert.equal(pos.placement, 'left');
    assert.equal(pos.left, 1340 - 14 - card.width);
  });

  test('places the card above a bottom-of-screen target', () => {
    const pos = placeTourCard(
      { left: 600, top: 980, width: 200, height: 40 },
      viewport,
      card
    );
    assert.equal(pos.placement, 'above');
    assert.equal(pos.top, 980 - 14 - card.height);
  });

  test('overlays the card at the bottom for viewport-filling targets', () => {
    const pos = placeTourCard(
      { left: 288, top: 120, width: 1050, height: 900 },
      viewport,
      card
    );
    assert.equal(pos.placement, 'overlay');
    assert.equal(pos.top, viewport.height - card.height - 16);
  });

  test('clamps the card inside a small viewport', () => {
    const small = { width: 390, height: 700 };
    const smallCard = { width: 358, height: 300 };
    const pos = placeTourCard({ left: 300, top: 10, width: 80, height: 36 }, small, smallCard);
    assert.ok(pos.left >= 16);
    assert.ok(pos.left + smallCard.width <= small.width - 16 + 1);
    assert.ok(pos.top >= 16);
    assert.ok(pos.top + smallCard.height <= small.height);
  });
});
