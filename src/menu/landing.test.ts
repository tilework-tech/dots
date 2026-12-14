import { describe, expect, it } from 'vitest';
import { getScenario, listScenarios } from '../campaign/catalogue';
import { INTRO_BEATS } from './campaign-intro';
import { CAMPAIGN_SHOT, missionShot } from './campaign-map';
import { PROFILES, inside, visible } from './framing.testkit';
import type { Rect } from './framing.testkit';
import { TABLE, chartFlight, landingMargins, landingShot, missionChart, predictWorldRect, rememberMargins } from './landing';
import { fitShot, shotAt } from './shots';
import type { Shot } from './shots';

const corners = (r: Rect): [number, number][] => [[r.x, r.y], [r.x + r.width, r.y + r.height]];
/** The sheet area in view on `p`'s screen with no column (the intro, a landing). */
const whole = (shot: Shot, p: (typeof PROFILES)[number]): Rect => {
  const { s, tx, ty } = fitShot(shot, p.width, p.height, 0);
  return { x: -tx / s, y: -ty / s, width: p.width / s, height: p.height / s };
};

describe('landing the table on the game’s first frame', () => {
  it('frames a plan exactly where the game will draw its map: corners within half a pixel', () => {
    const plans: Rect[] = [{ x: 1200, y: 120, width: 600, height: 360 }, { x: 300, y: 200, width: 122, height: 76 }, { x: 1250, y: 80, width: 480, height: 400 }];
    for (const p of PROFILES) for (const plan of plans) {
      const screen = predictWorldRect({ width: plan.width, height: plan.height }, { width: p.width, height: p.height });
      const { s, tx, ty } = fitShot(landingShot(plan, screen, p.width, p.height), p.width, p.height, 0);
      corners(plan).forEach(([x, y], i) => {
        const [sx, sy] = corners(screen)[i]!;
        expect(Math.abs(x * s + tx - sx), `${p.name} x`).toBeLessThan(0.5);
        expect(Math.abs(y * s + ty - sy), `${p.name} y`).toBeLessThan(0.5);
      });
    }
  });

  it('predicts the game’s whole-map fit: centred, inside the screen, at the map’s proportions', () => {
    for (const p of PROFILES) for (const bounds of [{ width: 400, height: 240 }, { width: 560, height: 380 }, { width: 220, height: 180 }]) {
      const r = predictWorldRect(bounds, { width: p.width, height: p.height });
      expect(r.width / r.height).toBeCloseTo(bounds.width / bounds.height, 6);
      expect(inside(r, { x: 0, y: 0, width: p.width, height: p.height })).toBe(true);
      expect(Math.abs(r.x + r.width / 2 - p.width / 2)).toBeLessThan(1);
    }
  });
});

describe('where the game will draw the map', () => {
  it('guesses the HUD’s room above and below the map, more for a mission (its dialogue box) than a skirmish', () => {
    for (const p of PROFILES) {
      const viewport = { width: p.width, height: p.height };
      const skirmish = landingMargins(viewport, 'skirmish', {});
      const mission = landingMargins(viewport, 'mission', {});
      expect(mission.top, p.name).toBeGreaterThan(skirmish.top);
      const r = predictWorldRect({ width: 400, height: 240 }, viewport, mission);
      expect(inside(r, { x: 0, y: 0, width: p.width, height: p.height }), p.name).toBe(true);
    }
  });

  it('once a match has shown where it really drew a map on this screen, predicts that exactly for the next one', () => {
    const viewport = { width: 1280, height: 800 };
    const bounds = { width: 400, height: 240 };
    const drawn = { x: 146.7, y: 142, width: 986.7, height: 592 };
    const memory = rememberMargins({}, viewport, 'mission', bounds, drawn);
    const next = predictWorldRect(bounds, viewport, landingMargins(viewport, 'mission', memory));
    for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(next[k] - drawn[k]), k).toBeLessThan(0.5);
    // Another map of other proportions on the same screen keeps the same HUD room.
    const wide = predictWorldRect({ width: 560, height: 260 }, viewport, landingMargins(viewport, 'mission', memory));
    expect(wide.y).toBeGreaterThanOrEqual(141);
    expect(landingMargins({ width: 844, height: 390 }, 'mission', memory)).toEqual(landingMargins({ width: 844, height: 390 }, 'mission', {}));
  });
});

describe('the mission chart: a second map on the table', () => {
  const missions = listScenarios().map((s) => ({ id: s.id, bounds: getScenario(s.id)!.map.bounds }));

  it('draws each mission’s map whole, at its own proportions, on its own sheet of paper', () => {
    for (const { id, bounds } of missions) {
      const chart = missionChart(bounds);
      expect(chart.plan.width / chart.plan.height, id).toBeCloseTo(bounds.width / bounds.height, 6);
      expect(inside(chart.plan, chart.paper), id).toBe(true);
      expect(inside(chart.paper, TABLE), `${id} lies on the table`).toBe(true);
    }
  });

  it('lies out of view while the campaign map, any mission close-up or the intro’s end is on screen, so it never pops in', () => {
    const lastBeat = INTRO_BEATS[INTRO_BEATS.length - 1]!.shot;
    for (const { id, bounds } of missions) {
      const chart = missionChart(bounds);
      for (const p of PROFILES) {
        const overlaps = (v: Rect): boolean => chart.paper.x < v.x + v.width && v.x < chart.paper.x + chart.paper.width && chart.paper.y < v.y + v.height && v.y < chart.paper.y + chart.paper.height;
        expect(overlaps(visible(CAMPAIGN_SHOT, p)), `${id} at the campaign map on ${p.name}`).toBe(false);
        expect(overlaps(visible(missionShot(id), p)), `${id} at its seal on ${p.name}`).toBe(false);
        expect(overlaps(whole(lastBeat, p)), `${id} at the intro's last beat on ${p.name}`).toBe(false);
        expect(overlaps(whole({ ...lastBeat, width: lastBeat.width * 1.25 }, p)), `${id} at the intro's briefing on ${p.name}`).toBe(false);
      }
    }
  });

  it('flies from the campaign map to the chart over the table: never past its edge, and the chart is in view well before landing and stays', () => {
    const lastBeat = INTRO_BEATS[INTRO_BEATS.length - 1]!.shot;
    for (const { id, bounds } of missions) {
      const chart = missionChart(bounds);
      for (const p of PROFILES) {
        const viewport = { width: p.width, height: p.height };
        const screen = predictWorldRect(bounds, viewport, landingMargins(viewport, 'mission', {}));
        const to = landingShot(chart.plan, screen, p.width, p.height);
        for (const [name, from] of [['campaign', CAMPAIGN_SHOT], ['seal', missionShot(id)], ['intro', { ...lastBeat, width: lastBeat.width * 1.25 }]] as [string, Shot][]) {
          const move = { from, to, ...chartFlight(from, to), start: 0, duration: 1000 };
          const seen = Array.from({ length: 101 }, (_, i) => {
            const v = whole(shotAt(move, i * 10), p);
            expect(inside(v, TABLE), `${id} from ${name} on ${p.name} @${i}%`).toBe(true);
            return inside(chart.plan, { x: v.x - 1, y: v.y - 1, width: v.width + 2, height: v.height + 2 });
          });
          const first = seen.indexOf(true);
          expect(first, `${id} from ${name} on ${p.name}`).toBeGreaterThanOrEqual(0);
          expect(first, `${id} from ${name} on ${p.name}: chart in view by 80%`).toBeLessThanOrEqual(80);
          expect(seen.slice(first).every(Boolean), `${id} from ${name} on ${p.name}: stays`).toBe(true);
        }
      }
    }
  });
});
