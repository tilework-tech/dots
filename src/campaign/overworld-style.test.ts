import { describe, expect, it } from 'vitest';
import { OVERWORLD } from './overworld';
import { NODE_RADIUS } from './overworld-map';
import { ACT_WASH, actWashes, campaignRoute } from './overworld-style';

const fresh = { completed: [] as string[] };
const after = (n: number): { completed: string[] } => ({ completed: OVERWORLD.slice(0, n).map((node) => node.id) });

describe('the campaign route', () => {
  it('runs from each mission to the next, in campaign order', () => {
    const route = campaignRoute(fresh);
    expect(route).toHaveLength(OVERWORLD.length - 1);
    route.forEach((leg, i) => {
      expect(leg.from).toBe(OVERWORLD[i]!.id);
      expect(leg.to).toBe(OVERWORLD[i + 1]!.id);
    });
  });

  it('starts and ends clear of the mission seals', () => {
    for (const leg of campaignRoute(fresh)) {
      const from = OVERWORLD.find((n) => n.id === leg.from)!;
      const to = OVERWORLD.find((n) => n.id === leg.to)!;
      const first = leg.points[0]!;
      const last = leg.points.at(-1)!;
      expect(Math.hypot(first[0] - from.x, first[1] - from.y)).toBeGreaterThanOrEqual(NODE_RADIUS);
      expect(Math.hypot(last[0] - to.x, last[1] - to.y)).toBeGreaterThanOrEqual(NODE_RADIUS);
    }
  });

  it('is inked up to the mission to play, then pencilled', () => {
    const route = campaignRoute(after(3));
    expect(route.slice(0, 2).every((leg) => leg.state === 'walked')).toBe(true);
    expect(route[2]!.state).toBe('next');
    expect(route.slice(3).every((leg) => leg.state === 'ahead')).toBe(true);
  });

  it('is all pencil for a new campaign except the way to the first mission', () => {
    const route = campaignRoute(fresh);
    expect(route.every((leg) => leg.state === 'ahead')).toBe(true);
  });

  it('is all ink once the campaign is won', () => {
    expect(campaignRoute(after(OVERWORLD.length)).every((leg) => leg.state === 'walked')).toBe(true);
  });

  it('bows a revisit beside its first visit rather than drawing a line through the seals', () => {
    for (const leg of campaignRoute(fresh)) {
      for (const node of OVERWORLD) {
        if (node.id === leg.from || node.id === leg.to) continue;
        for (const [x, y] of leg.points) expect(Math.hypot(x - node.x, y - node.y), `${leg.from}→${leg.to} over ${node.id}`).toBeGreaterThan(NODE_RADIUS * 0.6);
      }
    }
  });
});

describe('act washes', () => {
  it('cover every mission of their act', () => {
    for (const node of OVERWORLD) {
      const wash = actWashes(fresh).find((w) => w.act === node.act)!;
      expect(wash.blots.some((b) => Math.hypot(b.x - node.x, b.y - node.y) <= b.r * 0.6), node.id).toBe(true);
    }
  });

  it('wash the act being played strongest', () => {
    const firstAct = actWashes(fresh);
    expect(firstAct.find((w) => w.act === 1)!.opacity).toBeGreaterThan(firstAct.find((w) => w.act === 2)!.opacity);
    const secondAct = actWashes(after(OVERWORLD.findIndex((n) => n.act === 2)));
    expect(secondAct.find((w) => w.act === 2)!.opacity).toBeGreaterThan(secondAct.find((w) => w.act === 1)!.opacity);
  });

  it('give each act its own colour', () => {
    expect(new Set(Object.values(ACT_WASH)).size).toBe(3);
  });
});
