import { describe, expect, it } from 'vitest';
import { OVERWORLD } from '../campaign/overworld';
import { NODE_RADIUS } from '../campaign/overworld-map';
import { CAMPAIGN_SHOT, campaignFlight, missionShot } from './campaign-map';
import { HOME_SHOT, SHEET, mapToSheet, shotAt } from './shots';
import { PROFILES, inside, visible } from './framing.testkit';
import type { Rect } from './framing.testkit';

const seal = (id: string): Rect => {
  const node = OVERWORLD.find((n) => n.id === id)!;
  const c = mapToSheet(node.x, node.y);
  return { x: c.x - NODE_RADIUS, y: c.y - NODE_RADIUS, width: 2 * NODE_RADIUS, height: 2 * NODE_RADIUS };
};

describe('the campaign map on the table', () => {
  it('frames every mission seal beside the campaign column, on desktop and landscape phones', () => {
    for (const p of PROFILES) for (const node of OVERWORLD) {
      expect(inside(seal(node.id), visible(CAMPAIGN_SHOT, p)), `${node.id} on ${p.name}`).toBe(true);
    }
  });

  it('is closer on the map than the menu table, so arriving is a visible zoom (at least 8% closer)', () => {
    expect(CAMPAIGN_SHOT.width).toBeLessThan(HOME_SHOT.width * 0.92);
  });

  /** The flight from the menu for mission `id`, sampled every 1% of the way. */
  const flight = (id: string): ReturnType<typeof shotAt>[] => {
    const { to, via } = campaignFlight(id);
    return Array.from({ length: 101 }, (_, i) => shotAt({ from: HOME_SHOT, to, via, start: 0, duration: 1000 }, i * 10));
  };

  it('lands on the campaign map', () => {
    for (const node of OVERWORLD) expect(campaignFlight(node.id).to).toEqual(CAMPAIGN_SHOT);
  });

  it('dips low over the mission to play on the way: at its lowest, well inside the map and centred near that mission', () => {
    for (const node of OVERWORLD) {
      const lowest = flight(node.id).reduce((a, b) => (b.width < a.width ? b : a));
      // Clearly closer than the map itself (a quarter less sheet in frame), so it reads as a dive.
      expect(lowest.width, node.id).toBeLessThan(CAMPAIGN_SHOT.width * 0.75);
      // The mission sits in the middle third of that low frame.
      const c = mapToSheet(node.x, node.y);
      expect(Math.hypot(lowest.x - c.x, lowest.y - c.y), node.id).toBeLessThan(lowest.width / 6);
    }
  });

  it('stays over the sheet the whole flight: the frame is always centred on paper', () => {
    for (const node of OVERWORLD) for (const f of flight(node.id)) {
      expect(f.x > 0 && f.x < SHEET.width && f.y > 0 && f.y < SHEET.height, node.id).toBe(true);
    }
  });

  it('keeps the mission to play in view the whole flight, so its seal never jumps in', () => {
    for (const p of PROFILES) for (const node of OVERWORLD) {
      const { to, via } = campaignFlight(node.id);
      const move = { from: HOME_SHOT, to, via, start: 0, duration: 1000 };
      for (let i = 0; i <= 100; i++) {
        expect(inside(seal(node.id), visible(shotAt(move, i * 10), p)), `${node.id} on ${p.name} @${i}%`).toBe(true);
      }
    }
  });

  it('closes in on a mission before it starts: its seal in frame, at well over three times the map zoom', () => {
    for (const p of PROFILES) for (const node of OVERWORLD) {
      const shot = missionShot(node.id);
      expect(inside(seal(node.id), visible(shot, p)), `${node.id} on ${p.name}`).toBe(true);
      expect(shot.width).toBeLessThan(CAMPAIGN_SHOT.width / 3);
    }
  });
});
