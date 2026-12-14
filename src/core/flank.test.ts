/**
 * Behavioural tests for the game's premise: at equal numbers, how you move beats
 * how many you have. Equal 20-dot armies fight on an open field through the real
 * `Simulation` + `applyMoveOrder`; only survivors, health and the read-only
 * per-dot `front` / `flanked` values are read.
 */

import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Dot } from './dot';
import { Rng } from './rng';
import { Simulation } from './simulation';
import type { Vec2 } from './vec2';
import { applyMoveOrder } from '../input/order';

const DT = 1 / 60;
const N = 20;
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const DEFENCE: Vec2 = { x: 150, y: 150 };
const GAP = 30;

function block(sim: Simulation, side: string, n: number, cx: number, cy: number, rng: Rng, firstId: number): Dot[] {
  const dots: Dot[] = [];
  const rows = Math.ceil(n / 5);
  for (let k = 0; k < n; k++) {
    const pos = {
      x: cx + ((k % 5) - 2) * 2.2 + rng.range(-0.3, 0.3),
      y: cy + (Math.floor(k / 5) - (rows - 1) / 2) * 2.2 + rng.range(-0.3, 0.3),
    };
    dots.push(sim.addDot(createDot({ id: firstId + k, side, pos })));
  }
  return dots;
}

function send(sim: Simulation, side: string, dots: readonly Dot[], to: Vec2): void {
  applyMoveOrder(sim.dots, { owner: side, selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path: [to] });
}

/** Defenders stand their ground: each is ordered to where it stands. */
function defenders(sim: Simulation, rng: Rng): Dot[] {
  const dots = block(sim, 'B', N, DEFENCE.x, DEFENCE.y, rng, 1000);
  for (const d of dots) send(sim, 'B', [d], d.pos);
  return dots;
}

type Plan = (sim: Simulation, rng: Rng) => { at: number; go: () => void }[];

const frontal: Plan = (sim, rng) => {
  defenders(sim, rng);
  const a = block(sim, 'A', N, DEFENCE.x - GAP, DEFENCE.y, rng, 1);
  return [{ at: 0, go: () => send(sim, 'A', a, DEFENCE) }];
};

const pincer: Plan = (sim, rng) => {
  defenders(sim, rng);
  const west = block(sim, 'A', N / 2, DEFENCE.x - GAP, DEFENCE.y, rng, 1);
  const east = block(sim, 'A', N / 2, DEFENCE.x + GAP, DEFENCE.y, rng, 500);
  return [{ at: 0, go: () => send(sim, 'A', west, DEFENCE) }, { at: 0, go: () => send(sim, 'A', east, DEFENCE) }];
};

/** Half the army pins the defenders from the west; the other half hits their back once they are engaged. */
const rear: Plan = (sim, rng) => {
  defenders(sim, rng);
  const pin = block(sim, 'A', N / 2, DEFENCE.x - GAP, DEFENCE.y, rng, 1);
  const hammer = block(sim, 'A', N / 2, DEFENCE.x + GAP + 15, DEFENCE.y, rng, 500);
  for (const d of hammer) send(sim, 'A', [d], d.pos);
  return [{ at: 0, go: () => send(sim, 'A', pin, DEFENCE) }, { at: 3, go: () => send(sim, 'A', hammer, DEFENCE) }];
};

function fight(plan: Plan, seed: number): { attackerWon: boolean; exchange: number } {
  const sim = new Simulation({ world: { width: 300, height: 300 }, reinforcementPool: 0 });
  const events = plan(sim, new Rng(seed));
  const hp = (side: string) => sim.dots.filter((d) => d.side === side && d.hp > 0).reduce((s, d) => s + d.hp, 0);
  const alive = (side: string) => sim.dots.filter((d) => d.side === side && d.hp > 0).length;
  const a0 = hp('A');
  const b0 = hp('B');
  for (let tick = 0; tick < 90 * 60; tick++) {
    for (const e of events) if (tick === Math.round(e.at / DT)) e.go();
    sim.step(DT);
    if (alive('A') === 0 || alive('B') === 0) break;
  }
  return { attackerWon: alive('A') > alive('B'), exchange: (b0 - hp('B')) / (a0 - hp('A')) };
}

function campaign(plan: Plan): { wins: number; exchange: number } {
  const results = SEEDS.map((seed) => fight(plan, seed));
  const exchange = results.reduce((s, r) => s + r.exchange, 0) / results.length;
  return { wins: results.filter((r) => r.attackerWon).length, exchange };
}

describe('manoeuvre beats mass at equal numbers', () => {
  it('a head-on attack on an equal force trades about evenly', () => {
    const { exchange } = campaign(frontal);
    expect(exchange).toBeGreaterThan(0.8);
    expect(exchange).toBeLessThan(1.25);
  });

  it('a pincer from two sides wins at least 7 in 8 and trades at 1.4 or better', () => {
    const { wins, exchange } = campaign(pincer);
    expect(wins).toBeGreaterThanOrEqual(7);
    expect(exchange).toBeGreaterThanOrEqual(1.4);
  });

  it('hitting the back of an engaged force wins at least 7 in 8 and trades at 1.4 or better', () => {
    const { wins, exchange } = campaign(rear);
    expect(wins).toBeGreaterThanOrEqual(7);
    expect(exchange).toBeGreaterThanOrEqual(1.4);
  });
});

describe('read-only flank state for the renderer', () => {
  function engagedFromWest(): { sim: Simulation; defenders: Dot[] } {
    const sim = new Simulation({ world: { width: 300, height: 300 }, reinforcementPool: 0, attackDamagePerSecond: 0.01 });
    const rng = new Rng(1);
    const b = defenders(sim, rng);
    const a = block(sim, 'A', N, DEFENCE.x - GAP, DEFENCE.y, rng, 1);
    // Halt against the defenders' west face rather than wrapping round them.
    send(sim, 'A', a, { x: DEFENCE.x - 12, y: DEFENCE.y });
    for (let i = 0; i < 60 * 6; i++) sim.step(DT);
    return { sim, defenders: b };
  }

  it('a force fighting to its west faces west, and nobody is flanked', () => {
    const { defenders: b } = engagedFromWest();
    for (const d of b) {
      expect(d.front).toBeDefined();
      expect(d.front!.x).toBeLessThan(-0.7);
      expect(d.flanked ?? 0).toBeLessThan(0.1);
    }
  });

  it('the dots struck from behind a force fighting to its west read as flanked', () => {
    const { sim, defenders: b } = engagedFromWest();
    const hammer = block(sim, 'A', 6, DEFENCE.x + 20, DEFENCE.y, new Rng(2), 500);
    send(sim, 'A', hammer, DEFENCE);
    for (let i = 0; i < 60 * 3; i++) sim.step(DT);
    const eastHalf = b.filter((d) => d.hp > 0 && d.pos.x > DEFENCE.x + 2);
    expect(eastHalf.some((d) => (d.flanked ?? 0) > 0.5)).toBe(true);
    const westHalf = b.filter((d) => d.hp > 0 && d.pos.x < DEFENCE.x - 2);
    for (const d of westHalf) expect(d.flanked ?? 0).toBeLessThan(0.5);
  });
});
