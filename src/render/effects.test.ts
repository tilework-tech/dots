/**
 * Behaviour of the render-only battle effects: what a viewer sees drawn after the
 * simulation changes between two frames (a hit, a death, an exit, a capture), how the
 * screen shake answers the kill rate, and that watching never touches the simulation.
 */

import { describe, expect, it } from 'vitest';
import { createDot, type Dot } from '../core/dot';
import { createCapturePoint, type CapturePoint } from '../core/capture';
import { fitCamera } from './camera';
import type { Canvas2D } from './renderer';
import { BattleEffects, subscribeFlankHits } from './effects';
import { teamColor } from './colors';
import { Simulation } from '../core/simulation';
import { applyMoveOrder } from '../input/order';

interface Call { method: string; args: number[]; fillStyle: string; strokeStyle: string }

function recorder(): { ctx: Canvas2D; calls: Call[] } {
  const calls: Call[] = [];
  let fillStyle = '';
  let strokeStyle = '';
  const record = (method: string, args: number[]) => calls.push({ method, args, fillStyle, strokeStyle });
  const ctx: Canvas2D = {
    get fillStyle() { return fillStyle; },
    set fillStyle(v: string) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = v; },
    lineWidth: 1,
    fillRect: (x, y, w, h) => record('fillRect', [x, y, w, h]),
    beginPath: () => record('beginPath', []),
    arc: (x, y, r, a0, a1) => record('arc', [x, y, r, a0, a1]),
    moveTo: (x, y) => record('moveTo', [x, y]),
    lineTo: (x, y) => record('lineTo', [x, y]),
    fill: () => record('fill', []),
    stroke: () => record('stroke', []),
    setLineDash: () => undefined,
  };
  return { ctx, calls };
}

/** World 100×100 drawn 1:1 into a 100×100 viewport, so world and screen coordinates agree. */
const cam = fitCamera({ width: 100, height: 100 }, { width: 100, height: 100 });

function dot(id: number, side: 'A' | 'B', x: number, y: number, hp = 10): Dot {
  return createDot({ id, side, pos: { x, y }, maxHp: 10, hp });
}

function point(owner: 'A' | 'B' | null): CapturePoint {
  return createCapturePoint({ id: 'p', pos: { x: 50, y: 50 }, radius: 6, owner });
}

/** Arcs drawn whose centre lies within `tol` px of (x, y). */
function arcsNear(calls: Call[], x: number, y: number, tol = 1.5): Call[] {
  return calls.filter(c => c.method === 'arc' && Math.hypot(c.args[0]! - x, c.args[1]! - y) <= tol);
}

/** A fill whose style is (near) white was made right after an arc at (x, y). */
function whiteFillAt(calls: Call[], x: number, y: number): boolean {
  return calls.some((c, i) => c.method === 'arc' && Math.hypot(c.args[0]! - x, c.args[1]! - y) < 1
    && calls.slice(i + 1, i + 3).some(f => f.method === 'fill' && /^rgba\(255, ?255, ?255/.test(f.fillStyle)));
}

describe('BattleEffects', () => {
  it('flashes a dot white for a moment after it loses health', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 20, 20);
    fx.observe({ dots: [a], capturePoints: [] }, 0);
    a.hp = 7;
    fx.observe({ dots: [a], capturePoints: [] }, 0.016);

    const now = recorder();
    fx.drawOver(now.ctx, cam, [a], 0.03);
    expect(whiteFillAt(now.calls, 20, 20)).toBe(true);

    const later = recorder();
    fx.drawOver(later.ctx, cam, [a], 0.5);
    expect(whiteFillAt(later.calls, 20, 20)).toBe(false);
  });

  it('twinkles a dot under steady attrition instead of holding it white', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 20, 20);
    let whiteFrames = 0;
    let flashes = 0;
    for (let frame = 0; frame <= 60; frame++) {
      const t = frame / 60;
      flashes += fx.observe({ dots: [a], capturePoints: [] }, t).hits;
      const r = recorder();
      fx.drawOver(r.ctx, cam, [a], t);
      if (whiteFillAt(r.calls, 20, 20)) whiteFrames++;
      a.hp -= 0.08; // 0.8% of max health a frame: a long melee
    }
    expect(flashes).toBeGreaterThan(0);
    expect(whiteFrames).toBeLessThan(30);
  });

  it('does not flash a dot that heals', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 20, 20, 5);
    fx.observe({ dots: [a], capturePoints: [] }, 0);
    a.hp = 6;
    fx.observe({ dots: [a], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawOver(r.ctx, cam, [a], 0.03);
    expect(whiteFillAt(r.calls, 20, 20)).toBe(false);
  });

  it('pops a dot that dies beside an enemy and leaves a stain that lasts the match', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 30, 30, 1);
    const b = dot(2, 'B', 32, 30);
    fx.observe({ dots: [a, b], capturePoints: [] }, 0);
    const events = fx.observe({ dots: [b], capturePoints: [] }, 0.016);
    expect(events.deaths).toBe(1);

    const pop = recorder();
    fx.drawOver(pop.ctx, cam, [b], 0.1);
    expect(arcsNear(pop.calls, 30, 30, 8).length).toBeGreaterThan(0);

    const stain = recorder();
    fx.drawStains(stain.ctx, cam);
    const stains = arcsNear(stain.calls, 30, 30, 2).length;
    expect(stains).toBeGreaterThan(0);

    fx.observe({ dots: [b], capturePoints: [] }, 60);
    fx.drawOver(recorder().ctx, cam, [b], 60);
    const muchLater = recorder();
    fx.drawStains(muchLater.ctx, cam);
    expect(arcsNear(muchLater.calls, 30, 30, 2).length).toBe(stains);
  });

  it('draws the death pop in the dead dot\'s side colour', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 30, 30, 1);
    const b = dot(2, 'B', 32, 30);
    fx.observe({ dots: [a, b], capturePoints: [] }, 0);
    fx.observe({ dots: [b], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawOver(r.ctx, cam, [b], 0.05);
    const [cr, cg, cb] = [1, 3, 5].map(o => parseInt(teamColor('A').slice(o, o + 2), 16));
    const tint = new RegExp(`rgba\\(${cr}, ?${cg}, ?${cb}`);
    expect(r.calls.some(c => (c.method === 'stroke' && tint.test(c.strokeStyle)) || (c.method === 'fill' && tint.test(c.fillStyle)))).toBe(true);
  });

  it('treats a dot the simulation evacuated as an exit, not a death, even beside an enemy', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 30, 50, 1); // nearly dead and in contact: it looks like a kill
    const b = dot(2, 'B', 32, 50);
    const wasEvacuated = (id: number) => id === 1;
    fx.observe({ dots: [a, b], capturePoints: [], wasEvacuated }, 0);
    const events = fx.observe({ dots: [b], capturePoints: [], wasEvacuated }, 0.016);
    expect(events.deaths).toBe(0);
    const r = recorder();
    fx.drawStains(r.ctx, cam);
    fx.drawOver(r.ctx, cam, [b], 0.05);
    expect(arcsNear(r.calls, 30, 50, 3)).toHaveLength(0);
  });

  it('pops a dot killed outright from full health within one frame', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 30, 30);
    const b = dot(2, 'B', 32, 30);
    fx.observe({ dots: [a, b], capturePoints: [], wasEvacuated: () => false }, 0);
    expect(fx.observe({ dots: [b], capturePoints: [], wasEvacuated: () => false }, 0.016).deaths).toBe(1);
  });

  it('ignores a whole-board reset (most dots replaced at once)', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const before = Array.from({ length: 20 }, (_, i) => dot(i + 1, i % 2 ? 'B' : 'A', 40 + (i % 4), 40 + Math.floor(i / 4)));
    fx.observe({ dots: before, capturePoints: [] }, 0);
    const after = Array.from({ length: 20 }, (_, i) => dot(100 + i, i % 2 ? 'B' : 'A', 10, 10 + i));
    const events = fx.observe({ dots: after, capturePoints: [] }, 0.016);
    expect(events.deaths).toBe(0);
    const r = recorder();
    fx.drawStains(r.ctx, cam);
    expect(r.calls.filter(c => c.method === 'arc')).toHaveLength(0);
  });

  it('ignores the simulation replacing the board, however few dots it holds', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const before = [dot(1, 'A', 30, 30, 1), dot(2, 'B', 32, 30, 1)];
    fx.observe({ dots: before, capturePoints: [], getBoardResets: () => 0 }, 0);
    const after = [dot(3, 'A', 10, 10), dot(4, 'B', 90, 90)];
    expect(fx.observe({ dots: after, capturePoints: [], getBoardResets: () => 1 }, 0.016).deaths).toBe(0);
  });

  it('still pops most of a small board dying at once when the board was not replaced', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const dying = Array.from({ length: 10 }, (_, i) => dot(i + 1, 'A', 30, 30 + i * 2, 1));
    const killer = dot(99, 'B', 32, 38);
    fx.observe({ dots: [...dying, killer], capturePoints: [], getBoardResets: () => 0 }, 0);
    expect(fx.observe({ dots: [killer], capturePoints: [], getBoardResets: () => 0 }, 0.016).deaths).toBe(10);
  });

  it('shows nothing for an enemy that dies where the viewer cannot see', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 30, 30);
    const b = dot(2, 'B', 31.5, 30, 1);
    const blind = { canSee: () => false };
    fx.observe({ dots: [a, b], capturePoints: [] }, 0, blind);
    const events = fx.observe({ dots: [a], capturePoints: [] }, 0.016, blind);
    expect(events.deaths).toBe(0);
    const r = recorder();
    fx.drawStains(r.ctx, cam);
    fx.drawOver(r.ctx, cam, [a], 0.05);
    expect(arcsNear(r.calls, 31.5, 30, 1)).toHaveLength(0);
  });

  it('bursts a ring round a capture point when it changes hands', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    fx.observe({ dots: [], capturePoints: [point(null)] }, 0);
    const events = fx.observe({ dots: [], capturePoints: [point('A')] }, 0.016);
    expect(events.captures).toMatchObject([{ side: 'A' }]);
    const r = recorder();
    fx.drawOver(r.ctx, cam, [], 0.2);
    const rings = arcsNear(r.calls, 50, 50).filter(c => c.args[2]! > 6);
    expect(rings.length).toBeGreaterThan(0);
    const gone = recorder();
    fx.drawOver(gone.ctx, cam, [], 3);
    expect(arcsNear(gone.calls, 50, 50).filter(c => c.args[2]! > 6)).toHaveLength(0);
  });

  it('shows no capture when a whole-board reset hands the points back', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const before = Array.from({ length: 20 }, (_, i) => dot(i + 1, i % 2 ? 'B' : 'A', 40 + (i % 4), 40 + Math.floor(i / 4)));
    fx.observe({ dots: before, capturePoints: [point('A')] }, 0);
    const after = Array.from({ length: 20 }, (_, i) => dot(100 + i, i % 2 ? 'B' : 'A', 10, 10 + i));
    expect(fx.observe({ dots: after, capturePoints: [point('B')] }, 0.016).captures).toHaveLength(0);
  });

  it('still pops the last few dots of a small fight that die together', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = [dot(1, 'A', 30, 30, 1), dot(2, 'A', 30, 33, 1), dot(3, 'A', 30, 36, 1)];
    const b = dot(4, 'B', 32, 33);
    fx.observe({ dots: [...a, b], capturePoints: [] }, 0);
    expect(fx.observe({ dots: [b], capturePoints: [] }, 0.016).deaths).toBe(3);
  });

  it('does not flash a hit dot once the viewer has lost sight of it', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const b = dot(2, 'B', 20, 20);
    fx.observe({ dots: [b], capturePoints: [] }, 0);
    b.hp = 6;
    fx.observe({ dots: [b], capturePoints: [] }, 0.016);
    fx.observe({ dots: [b], capturePoints: [] }, 0.032, { canSee: () => false });
    const r = recorder();
    fx.drawOver(r.ctx, cam, [b], 0.04);
    expect(whiteFillAt(r.calls, 20, 20)).toBe(false);
  });

  it('does not shake for a lone death but does when many die within a second', () => {
    const lone = new BattleEffects({ localSide: 'A' });
    killPairs(lone, 1, 0);
    expect(magnitude(lone.shakeOffset(0.1))).toBeLessThan(0.5);

    const rout = new BattleEffects({ localSide: 'A' });
    killPairs(rout, 12, 0);
    const peak = Math.max(...[0.05, 0.1, 0.15, 0.2, 0.25].map(t => magnitude(rout.shakeOffset(t))));
    expect(peak).toBeGreaterThan(1);
    expect(magnitude(rout.shakeOffset(5))).toBe(0);
  });

  it('never shakes when shake is turned off', () => {
    const fx = new BattleEffects({ localSide: 'A', shake: false });
    killPairs(fx, 12, 0);
    for (const t of [0.05, 0.1, 0.2]) expect(magnitude(fx.shakeOffset(t))).toBe(0);
  });

  it('keeps the number of live particles bounded however many die', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    killPairs(fx, 1000, 0);
    const r = recorder();
    fx.drawOver(r.ctx, cam, [], 0.05);
    expect(r.calls.filter(c => c.method === 'arc' || c.method === 'fillRect').length).toBeLessThanOrEqual(400);
  });

  it('leaves the simulation snapshot untouched', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const dots = [dot(1, 'A', 30, 30, 4), dot(2, 'B', 32, 30)];
    const points = [point('B')];
    fx.observe({ dots, capturePoints: points }, 0);
    dots[0]!.hp = 2;
    const before = JSON.stringify({ dots, points });
    fx.observe({ dots, capturePoints: points }, 0.016);
    fx.drawOver(recorder().ctx, cam, dots, 0.02);
    fx.drawStains(recorder().ctx, cam);
    fx.shakeOffset(0.02);
    expect(JSON.stringify({ dots, points })).toBe(before);
  });
});

/** Kill `n` side-A dots, each beside a B dot, within one frame at time `t`. */
function killPairs(fx: BattleEffects, n: number, t: number): void {
  const victims = Array.from({ length: n }, (_, i) => dot(i + 1, 'A', 10 + (i % 80), 10 + Math.floor(i / 80), 1));
  const killers = victims.map((v, i) => dot(10_000 + i, 'B', v.pos.x + 1.5, v.pos.y));
  const bystanders = Array.from({ length: n * 2 }, (_, i) => dot(20_000 + i, 'A', 95, 95));
  fx.observe({ dots: [...victims, ...killers, ...bystanders], capturePoints: [] }, t);
  fx.observe({ dots: [...killers, ...bystanders], capturePoints: [] }, t + 0.016);
}

function magnitude(v: { x: number; y: number }): number {
  return Math.hypot(v.x, v.y);
}

describe('telegraphing losses that cost the mission', () => {
  /** Precious: our civilians (wagons, stragglers) and wounded. */
  const precious = (d: Dot) => d.side === 'A' && (d.role === 'civilian' || d.wounded === true);
  const wagon = (id: number, x: number, y: number, hp = 10) => createDot({ id, side: 'A', role: 'civilian', pos: { x, y }, maxHp: 10, hp });
  const view = { x: 0, y: 0, width: 100, height: 100 };

  /** Red strokes or fills drawn within `tol` px of (x, y). */
  function redNear(calls: Call[], x: number, y: number, tol: number): boolean {
    return calls.some((c, i) => (c.method === 'arc' || c.method === 'moveTo' || c.method === 'lineTo')
      && Math.hypot(c.args[0]! - x, c.args[1]! - y) <= tol
      && calls.slice(i, i + 8).some(s => (s.method === 'stroke' && /^rgba\(196, ?48, ?43/.test(s.strokeStyle)) || (s.method === 'fill' && /^rgba\(196, ?48, ?43/.test(s.fillStyle))));
  }

  it('rings one of our wagons in red while it is under attack', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const w = wagon(1, 40, 40);
    fx.observe({ dots: [w], capturePoints: [] }, 0);
    w.hp = 9.5;
    fx.observe({ dots: [w], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawAlerts(r.ctx, cam, view, [w], 0.5);
    expect(redNear(r.calls, 40, 40, 1)).toBe(true);
    const later = recorder();
    fx.drawAlerts(later.ctx, cam, view, [w], 5);
    expect(redNear(later.calls, 40, 40, 1)).toBe(false);
  });

  it('does not ring an ordinary soldier that is hit', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const s = dot(1, 'A', 40, 40);
    fx.observe({ dots: [s], capturePoints: [] }, 0);
    s.hp = 5;
    fx.observe({ dots: [s], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawAlerts(r.ctx, cam, view, [s], 0.5);
    expect(r.calls.filter(c => c.method === 'stroke' || c.method === 'fill')).toHaveLength(0);
  });

  it('leaves a red mark where one of our wagons was lost, for a few seconds', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const w = wagon(1, 40, 40, 1);
    const raider = dot(2, 'B', 42, 40);
    fx.observe({ dots: [w, raider], capturePoints: [] }, 0);
    const events = fx.observe({ dots: [raider], capturePoints: [] }, 0.016);
    expect(events.preciousLosses).toBe(1);
    const soon = recorder();
    fx.drawAlerts(soon.ctx, cam, view, [raider], 3);
    expect(redNear(soon.calls, 40, 40, 8)).toBe(true);
    const gone = recorder();
    fx.drawAlerts(gone.ctx, cam, view, [raider], 10);
    expect(redNear(gone.calls, 40, 40, 8)).toBe(false);
  });

  it('does not count a wagon that leaves the field unhurt as lost, even past an enemy', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const w = wagon(1, 2, 40);
    const raider = dot(2, 'B', 4, 40);
    const wasEvacuated = (id: number) => id === 1;
    fx.observe({ dots: [w, raider], capturePoints: [], wasEvacuated }, 0);
    expect(fx.observe({ dots: [raider], capturePoints: [], wasEvacuated }, 0.016).preciousLosses).toBe(0);
  });

  it('points to a wagon under attack that is hidden under the HUD bar', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const w = wagon(1, 50, 5); // inside the canvas, but under a 20-px bar
    fx.observe({ dots: [w], capturePoints: [] }, 0);
    w.hp = 9;
    fx.observe({ dots: [w], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawAlerts(r.ctx, cam, { x: 0, y: 20, width: 100, height: 80 }, [w], 0.3);
    expect(redNear(r.calls, 50, 20 + 14, 10)).toBe(true);
  });

  it('points from the screen edge to a wagon under attack out of view', () => {
    const fx = new BattleEffects({ localSide: 'A', isPrecious: precious });
    const w = wagon(1, 300, 50); // far to the right of the 100-px-wide view
    fx.observe({ dots: [w], capturePoints: [] }, 0);
    w.hp = 9;
    fx.observe({ dots: [w], capturePoints: [] }, 0.016);
    const r = recorder();
    fx.drawAlerts(r.ctx, cam, view, [w], 0.3);
    // A red marker on the right edge, level with the wagon.
    expect(redNear(r.calls, 95, 50, 8)).toBe(true);
    expect(redNear(r.calls, 5, 50, 8)).toBe(false);
  });
});

describe('flank impact feedback', () => {
  it('marks a visible damaging rear blow with a phone-sized tag and a distinct impact notification', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'A', 20, 20);
    a.front = { x: 1, y: 0 };
    a.cohesionGroupId = 1;
    const impacts: number[] = [];
    const unsubscribe = subscribeFlankHits(e => impacts.push(e.strength));
    try {
      fx.observe({ dots: [a], capturePoints: [] }, 0);
      a.hp -= 2; a.flanked = 0.5;
      fx.observe({ dots: [a], capturePoints: [] }, 0.1);
      const r = recorder();
      const labels: string[] = [];
      const fonts: string[] = [];
      r.ctx.fillText = text => { labels.push(text); fonts.push(r.ctx.font!); };
      fx.drawOver(r.ctx, cam, [a], 0.2, 2);
      expect(labels).toContain('Flank hit!');
      expect(r.calls.filter(c => c.method === 'lineTo').length).toBeGreaterThanOrEqual(2);
      expect(r.calls.some(c => c.method === 'stroke')).toBe(true);
      expect(parseFloat(fonts[0]!)).toBeGreaterThanOrEqual(24);
      expect(impacts).toEqual([0.5]);
      const expired: string[] = [];
      r.ctx.fillText = text => expired.push(text);
      fx.drawOver(r.ctx, cam, [a], 2, 2);
      expect(expired).toEqual([]);
    } finally { unsubscribe(); }
  });

  it.each(['front', 'fading', 'hidden', 'healing', 'classic'] as const)('does not announce %s as a flank hit', kind => {
    const fx = new BattleEffects({ localSide: 'A' });
    const a = dot(1, 'B', 20, 20, 7);
    a.front = kind === 'classic' ? undefined : { x: 1, y: 0 }; a.flanked = kind === 'fading' ? 0.8 : 0;
    const impacts: number[] = [];
    const unsubscribe = subscribeFlankHits(e => impacts.push(e.strength));
    try {
      const viewer = { canSee: () => kind !== 'hidden' };
      fx.observe({ dots: [a], capturePoints: [] }, 0, viewer);
      a.hp += kind === 'healing' ? 2 : -2;
      a.flanked = kind === 'front' ? 0 : 0.5;
      fx.observe({ dots: [a], capturePoints: [] }, 0.1, viewer);
      const labels: string[] = [];
      const r = recorder(); r.ctx.fillText = text => labels.push(text);
      fx.drawOver(r.ctx, cam, [a], 0.2);
      expect(labels).toEqual([]);
      expect(impacts).toEqual([]);
    } finally { unsubscribe(); }
  });

  it('groups simultaneous impacts and throttles repeat notifications without mutating the observed dots', () => {
    const fx = new BattleEffects({ localSide: 'A' });
    const dots = [dot(1, 'A', 20, 20), dot(2, 'A', 21, 20)];
    for (const d of dots) { d.front = { x: 1, y: 0 }; d.cohesionGroupId = 1; }
    let notifications = 0;
    const unsubscribe = subscribeFlankHits(() => notifications++);
    try {
      fx.observe({ dots, capturePoints: [] }, 0);
      for (const d of dots) { d.hp -= 2; d.flanked = 0.5; }
      const before = JSON.stringify(dots);
      fx.observe({ dots, capturePoints: [] }, 0.1);
      expect(JSON.stringify(dots)).toBe(before);
      for (const d of dots) d.hp -= 2;
      fx.observe({ dots, capturePoints: [] }, 0.2);
      expect(notifications).toBe(1);
      const labels: string[] = [];
      const r = recorder(); r.ctx.fillText = text => labels.push(text);
      fx.drawOver(r.ctx, cam, dots, 0.3);
      expect(labels).toHaveLength(1);
    } finally { unsubscribe(); }
  });
});


it('observes real rear combat without changing the simulated battle or its result', () => {
  const makeBattle = () => {
    const sim = new Simulation({ world: { width: 100, height: 100 }, reinforcementPool: 0 });
    for (const side of ['A', 'B']) for (let i = 0; i < 12; i++) {
      const x = side === 'B' ? 50 + (i % 3) * 2.2 : i < 6 ? 30 : 72;
      const d = sim.addDot(createDot({ id: (side === 'A' ? 1 : 100) + i, side,
        pos: { x, y: 46 + Math.floor(i / 3) * 2.2 } }));
      if (side === 'B') d.front = { x: -1, y: 0 };
      applyMoveOrder(sim.dots, { owner: side, selection: { kind: 'ids', ids: [d.id] },
        path: [side === 'A' ? { x: 52, y: 50 } : { ...d.pos }] });
    }
    return sim;
  };
  const watched = makeBattle(), control = makeBattle();
  const fx = new BattleEffects({ localSide: 'A' });
  let impacts = 0;
  const unsubscribe = subscribeFlankHits(() => impacts++);
  try {
    fx.observe(watched, 0);
    for (let tick = 1; tick <= 60 * 12; tick++) {
      watched.step(1 / 60); control.step(1 / 60);
      fx.observe(watched, tick / 60);
      fx.drawOver(recorder().ctx, cam, watched.dots, tick / 60);
    }
    expect(impacts).toBeGreaterThan(0);
    expect(watched.dots).toEqual(control.dots);
    expect(watched.getMatchStatus()).toEqual(control.getMatchStatus());
    expect(watched.getMatchResult()).toEqual(control.getMatchResult());
  } finally { unsubscribe(); }
});
