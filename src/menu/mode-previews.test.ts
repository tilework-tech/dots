import { describe, expect, it } from 'vitest';
import { OVERWORLD_LABELS, labelBox, landAt } from '../campaign/overworld-map';
import { SOLO_MODES } from './menu';
import type { SoloModeId } from './menu';
import { authoredMap, listAuthoredMaps } from '../core/authored-maps';
import { capturePointsOf, payloadsOf, regionsOf } from '../core/map';
import type { MapData } from '../core/map';
import { MODE_PREVIEWS, PREVIEW_PERIOD, previewAreas, previewDots as dotsOn, previewField, previewLayout, previewMove, previewShot } from './mode-previews';
import type { PreviewDot, PreviewLayout } from './mode-previews';
import { HOME_SHOT, SHEET, shotAt } from './shots';
import { PROFILES, inside, visible } from './framing.testkit';
import type { Shot } from './shots';

/** Every authored map of `mode`, as the menu would offer it. */
const mapsOf = (mode: SoloModeId): MapData[] => listAuthoredMaps(mode).map((m) => authoredMap(mode, 0, m.id)!);
const layoutOf = (mode: SoloModeId, map = mapsOf(mode)[0]!): PreviewLayout => previewLayout(mode, map);
/** The loop on `mode`'s first map, unless another layout is given. */
const previewDots = (mode: SoloModeId, t: number, layout = layoutOf(mode)): PreviewDot[] => dotsOn(mode, t, layout);
const near = (d: PreviewDot, x: number, y: number, r: number): boolean => Math.hypot(d.x - x, d.y - y) <= r;
/** Past the loop's draw-in and before its draw-out (radii grow over the first and last 0.45 s). */
const SETTLED = 0.6;
const times = (step = 0.1): number[] => Array.from({ length: Math.round(PREVIEW_PERIOD / step) }, (_, i) => i * step);

describe('mode previews drawn on the war map', () => {
  it('puts each mode on its own ground: on land, fields apart, inside the sheet', () => {
    for (const mode of SOLO_MODES) {
      const { spot } = MODE_PREVIEWS[mode];
      expect(landAt(spot.x, spot.y), mode).toBe('mainland');
      const f = previewField(mode);
      expect(inside(f, { x: 0, y: 0, width: SHEET.width, height: SHEET.height }), mode).toBe(true);
    }
    for (const a of SOLO_MODES) for (const b of SOLO_MODES) {
      if (a === b) continue;
      const fa = previewField(a);
      const fb = previewField(b);
      const overlap = fa.x < fb.x + fb.width && fb.x < fa.x + fa.width && fa.y < fb.y + fb.height && fb.y < fa.y + fa.height;
      expect(overlap, `${a} / ${b}`).toBe(false);
    }
  });

  it("plays each mode on open ground: no place name on the map runs under its arena or its lettering", () => {
    for (const mode of SOLO_MODES) for (const [part, f] of Object.entries(previewAreas(mode))) {
      for (const label of OVERWORLD_LABELS) {
        const b = labelBox(label);
        const left = b.left + SHEET.mapX;
        const top = b.top + SHEET.mapY;
        const right = b.right + SHEET.mapX;
        const bottom = b.bottom + SHEET.mapY;
        const overlap = left < f.x + f.width && f.x < right && top < f.y + f.height && f.y < bottom;
        expect(overlap, `${mode} ${part} / ${label.text}`).toBe(false);
      }
    }
  });

  it('frames the title and field beside the menu on desktop and landscape phones', () => {
    for (const mode of SOLO_MODES) for (const p of PROFILES) {
      expect(inside(previewField(mode), visible(previewShot(mode), p)), `${mode} on ${p.name}`).toBe(true);
    }
  });

  it('keeps every dot of the action on the drawn map, on every map of every mode', () => {
    for (const mode of SOLO_MODES) for (const map of mapsOf(mode)) {
      const layout = layoutOf(mode, map);
      const r = layout.plan;
      for (const t of times(0.25)) for (const d of previewDots(mode, t, layout)) {
        expect(inside({ x: d.x - 1, y: d.y - 1, width: 2, height: 2 }, { x: r.x - 3, y: r.y - 3, width: r.width + 6, height: r.height + 6 }), `${mode} ${map.presentation!.id} @${t}`).toBe(true);
      }
    }
  });

  it("draws the selected map whole, at its own proportions, inside the mode's arena", () => {
    for (const mode of SOLO_MODES) expect(mapsOf(mode).length, mode).toBeGreaterThanOrEqual(1);
    for (const mode of SOLO_MODES) for (const map of mapsOf(mode)) {
      const { plan } = layoutOf(mode, map);
      const name = `${mode} ${map.presentation!.id}`;
      expect(inside(plan, previewAreas(mode).arena), name).toBe(true);
      expect(inside(plan, previewField(mode)), name).toBe(true);
      expect(plan.width / plan.height, name).toBeCloseTo(map.bounds.width / map.bounds.height, 2);
      const arena = previewAreas(mode).arena;
      expect(Math.max(plan.width / arena.width, plan.height / arena.height), `${name} fills the arena`).toBeGreaterThan(0.97);
    }
  });

  it('places the world on the sheet so the drawn map and its corners line up', () => {
    for (const mode of SOLO_MODES) for (const map of mapsOf(mode)) {
      const layout = layoutOf(mode, map);
      const tl = layout.toSheet(0, 0);
      const br = layout.toSheet(map.bounds.width, map.bounds.height);
      expect(tl.x).toBeCloseTo(layout.plan.x, 6);
      expect(tl.y).toBeCloseTo(layout.plan.y, 6);
      expect(br.x).toBeCloseTo(layout.plan.x + layout.plan.width, 6);
      expect(br.y).toBeCloseTo(layout.plan.y + layout.plan.height, 6);
    }
  });

  it('once a field comes into view on the way there, it stays in view: from the whole map and from every other mode', () => {
    const starts: [string, Shot][] = [['home', HOME_SHOT], ...SOLO_MODES.map((m): [string, Shot] => [m, previewShot(m)])];
    for (const mode of SOLO_MODES) for (const [fromName, from] of starts) {
      if (fromName === mode) continue;
      const { to, via } = previewMove(from, mode);
      for (const p of PROFILES) {
        const move = { from, to, ...(via ? { via } : {}), start: 0, duration: 1000 };
        const seen = Array.from({ length: 101 }, (_, i) => inside(previewField(mode), visible(shotAt(move, i * 10), p)));
        const first = seen.indexOf(true);
        expect(first, `${fromName} → ${mode} on ${p.name}`).toBeGreaterThanOrEqual(0);
        expect(first, `${fromName} → ${mode} on ${p.name}: in view by 60%`).toBeLessThanOrEqual(60);
        expect(seen.slice(first).every(Boolean), `${fromName} → ${mode} on ${p.name}: never leaves`).toBe(true);
      }
    }
  });

  it('acts each mode out with both armies all the way through', () => {
    for (const mode of SOLO_MODES) for (const t of times(0.5)) {
      if (t < SETTLED || t > PREVIEW_PERIOD - SETTLED) continue;
      const dots = previewDots(mode, t).filter((d) => (d.shape ?? 'dot') === 'dot');
      expect(dots.some((d) => d.side === 'a'), `${mode} @${t}`).toBe(true);
      expect(dots.some((d) => d.side === 'b'), `${mode} @${t}`).toBe(true);
    }
  });

  it('loops: the same moment in every cycle looks the same, and each mode differs from the others', () => {
    const rounded = (dots: PreviewDot[]): string => JSON.stringify(dots.map((d) => [Math.round(d.x * 100), Math.round(d.y * 100), d.side, d.shape ?? 'dot']));
    for (const mode of SOLO_MODES) for (const map of mapsOf(mode)) {
      const layout = layoutOf(mode, map);
      expect(rounded(previewDots(mode, 2.25, layout))).toBe(rounded(previewDots(mode, 2.25 + PREVIEW_PERIOD * 3, layout)));
    }
    expect(new Set(SOLO_MODES.map((mode) => JSON.stringify(previewDots(mode, 4)))).size).toBe(SOLO_MODES.length);
  });

});

/** A world position on `layout`'s drawn map, on the sheet. */
function onSheet(layout: PreviewLayout, p: { x: number; y: number }): [number, number] {
  const o = layout.toSheet(p.x, p.y);
  return [o.x, o.y];
}

/** Who holds each of the real map's capture points at `t` (the ownership ring drawn on it), or null. */
function owners(mode: SoloModeId, t: number, map = mapsOf(mode)[0]!): (string | null)[] {
  const layout = layoutOf(mode, map);
  const rings = previewDots(mode, t, layout).filter((d) => d.shape === 'ring');
  return capturePointsOf(map).map((p) => rings.find((d) => near(d, ...onSheet(layout, p.pos), 0.5))?.side ?? null);
}

describe('capture points read at a glance', () => {
  const pointModes: SoloModeId[] = ['linear-cp', 'domination', 'attack-defend', 'koth'];

  it("rings the selected map's own capture points, and ownership changes hands, on every map of every point mode", () => {
    for (const mode of pointModes) for (const map of mapsOf(mode)) {
      const name = `${mode} ${map.presentation!.id}`;
      let changes = 0;
      const everHeld = capturePointsOf(map).map(() => false);
      let last = owners(mode, SETTLED, map);
      for (const t of times(0.1)) {
        if (t < SETTLED || t > PREVIEW_PERIOD - SETTLED) continue;
        const now = owners(mode, t, map);
        now.forEach((o, i) => { if (o) everHeld[i] = true; });
        const layout = layoutOf(mode, map);
        for (const ring of previewDots(mode, t, layout).filter((d) => d.shape === 'ring')) {
          expect(capturePointsOf(map).some((p) => near(ring, ...onSheet(layout, p.pos), 0.5)), `${name}: a ring off the map's points @${t}`).toBe(true);
        }
        changes += now.filter((o, i) => o !== last[i]).length;
        last = now;
      }
      expect(changes, name).toBeGreaterThanOrEqual(2);
      expect(everHeld.every(Boolean), `${name}: every point is held at some moment`).toBe(true);
    }
  });


  it('Control Points is a fight: points flip both ways and men fall on both sides', () => {
    const flips = { toA: 0, toB: 0 };
    let last = owners('linear-cp', SETTLED);
    const soldiers = (t: number, side: 'a' | 'b'): number => previewDots('linear-cp', t).filter((d) => (d.shape ?? 'dot') === 'dot' && d.side === side).length;
    for (const t of times(0.1)) {
      if (t < SETTLED) continue;
      const now = owners('linear-cp', t);
      now.forEach((o, i) => { if (o !== last[i] && o === 'a') flips.toA++; if (o !== last[i] && o === 'b') flips.toB++; });
      last = now;
    }
    expect(flips.toA).toBeGreaterThanOrEqual(2);
    expect(flips.toB).toBeGreaterThanOrEqual(1);
    const loop = times(0.1).filter((t) => t > SETTLED && t < PREVIEW_PERIOD - SETTLED);
    for (const side of ['a', 'b'] as const) {
      const fell = loop.some((t, i) => i > 0 && soldiers(t, side) < soldiers(loop[i - 1]!, side));
      expect(fell, `men fall on side ${side}`).toBe(true);
    }
  });

});

describe('Attack / Defend on the map', () => {
  it("the attackers take the map's points in the order they unlock, and the points they never reach stay the defenders'", () => {
    for (const map of mapsOf('attack-defend')) {
      const name = map.presentation!.id;
      const points = capturePointsOf(map);
      const firstTaken = (i: number): number => times(0.1).find((t) => t > SETTLED && owners('attack-defend', t, map)[i] === 'a') ?? Infinity;
      expect(firstTaken(0), `${name}: the first point falls`).toBeLessThan(PREVIEW_PERIOD);
      expect(firstTaken(0), `${name}: in unlock order`).toBeLessThan(firstTaken(1));
      const untouched = points.map((_, i) => i).filter((i) => firstTaken(i) === Infinity);
      expect(untouched.length, `${name}: a point is left to defend`).toBeGreaterThan(0);
      for (const i of untouched) {
        for (const t of times(0.5)) if (t > SETTLED && t < PREVIEW_PERIOD - SETTLED) expect(owners('attack-defend', t, map)[i], `${name} point ${i} @${t}`).toBe('b');
      }
    }
  });
});

describe('Capture the Flag on the map', () => {
  const flags = (t: number): PreviewDot[] => previewDots('ctf', t).filter((d) => d.shape === 'flag');
  /** The real map's base circles, on the sheet. */
  const bases = (map = mapsOf('ctf')[0]!): { a: [number, number]; b: [number, number] } => {
    const layout = layoutOf('ctf', map);
    const centre = (id: string): [number, number] => onSheet(layout, regionsOf(map).find((r) => r.id === id)!.pos);
    return { a: centre('base-A'), b: centre('base-B') };
  };

  it("stands each flag on the selected map's own base at the start of the loop, on every map", () => {
    for (const map of mapsOf('ctf')) {
      const layout = layoutOf('ctf', map);
      const { a, b } = bases(map);
      const at = previewDots('ctf', 0.1, layout).filter((d) => d.shape === 'flag');
      expect(near(at.find((f) => f.side === 'a')!, ...a, 1), map.presentation!.id).toBe(true);
      expect(near(at.find((f) => f.side === 'b')!, ...b, 1), map.presentation!.id).toBe(true);
    }
  });

  it('shows both flags all the way through', () => {
    for (const t of times(0.2)) {
      if (t < SETTLED || t > PREVIEW_PERIOD - SETTLED) continue;
      expect(flags(t).map((f) => f.side).sort(), `@${t}`).toEqual(['a', 'b']);
    }
  });

  it('a blue runner takes the red flag and carries it home to the blue base, on every map', () => {
    for (const map of mapsOf('ctf')) {
    const layout = layoutOf('ctf', map);
    const flags = (t: number): PreviewDot[] => previewDots('ctf', t, layout).filter((d) => d.shape === 'flag');
    const { a, b } = bases(map);
    const R = Math.hypot(a[0] - b[0], a[1] - b[1]) * 0.15;
    const red = (t: number): PreviewDot => flags(t).find((f) => f.side === 'b')!;
    const ts = times(0.1).filter((t) => t > SETTLED && t < PREVIEW_PERIOD - SETTLED);
    expect(near(red(ts[0]!), ...b, R), 'starts at the red base').toBe(true);
    const carried = ts.filter((t) => !near(red(t), ...b, R) && !near(red(t), ...a, R));
    expect(carried.length, 'carried across the field').toBeGreaterThan(10);
    for (const t of carried) {
      const runner = previewDots('ctf', t, layout).some((d) => (d.shape ?? 'dot') === 'dot' && d.side === 'a' && near(d, red(t).x, red(t).y, 6));
      expect(runner, `${map.presentation!.id}: a blue runner under the red flag @${t}`).toBe(true);
    }
    expect(ts.some((t) => near(red(t), ...a, R)), 'reaches the blue base').toBe(true);
    }
  });

  it('a red runner grabs the blue flag, blue catches him, and the flag goes back to the blue base, on every map', () => {
    for (const map of mapsOf('ctf')) {
    const layout = layoutOf('ctf', map);
    const flags = (t: number): PreviewDot[] => previewDots('ctf', t, layout).filter((d) => d.shape === 'flag');
    const { a, b } = bases(map);
    const R = Math.hypot(a[0] - b[0], a[1] - b[1]) * 0.15;
    const blue = (t: number): PreviewDot => flags(t).find((f) => f.side === 'a')!;
    const ts = times(0.1).filter((t) => t > SETTLED && t < PREVIEW_PERIOD - SETTLED);
    const away = ts.filter((t) => !near(blue(t), ...a, R));
    expect(away.length, 'the blue flag leaves its base').toBeGreaterThan(5);
    const soldiersNear = (t: number, side: 'a' | 'b'): boolean =>
      previewDots('ctf', t, layout).some((d) => (d.shape ?? 'dot') === 'dot' && d.side === side && near(d, blue(t).x, blue(t).y, 6));
    expect(away.filter((t) => soldiersNear(t, 'b')).length, 'carried by a red runner').toBeGreaterThan(3);
    expect(away.some((t) => soldiersNear(t, 'a') && soldiersNear(t, 'b')), 'blue catches the carrier').toBe(true);
    expect(ts.some((t) => near(blue(t), ...b, 2 * R)), 'never reaches the red base').toBe(false);
    expect(near(blue(ts[ts.length - 1]!), ...a, R), 'back home by the end').toBe(true);
    }
  });

  it('keeps score with a tally', () => {
    const tally = (t: number): number => previewDots('ctf', t).filter((d) => d.shape === 'tally' && d.side === 'a').length;
    expect(tally(PREVIEW_PERIOD - 0.7)).toBeGreaterThan(tally(1));
  });
});

describe('Escort on the map', () => {
  /** Distance from `p` to the polyline `path` (sheet units). */
  const off = (p: { x: number; y: number }, path: [number, number][]): number => Math.min(...path.slice(1).map(([bx, by], i) => {
    const [ax, ay] = path[i]!;
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - ax) * (bx - ax) + (p.y - ay) * (by - ay)) / l2));
    return Math.hypot(p.x - (ax + (bx - ax) * k), p.y - (ay + (by - ay) * k));
  }));

  it("runs the wagon along the selected map's own track, from its start, on every map", () => {
    for (const map of mapsOf('escort')) {
      const layout = layoutOf('escort', map);
      const path = payloadsOf(map)[0]!.path.map((p) => onSheet(layout, p));
      const wagon = (t: number): PreviewDot => previewDots('escort', t, layout).find((d) => d.side === 'ink' && (d.shape ?? 'dot') === 'dot')!;
      expect(near(wagon(0.1), ...path[0]!, 0.5), map.presentation!.id).toBe(true);
      const length = path.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - path[i]![0], y - path[i]![1]), 0);
      let travelled = 0;
      let last = wagon(0);
      for (const t of times(0.1)) {
        expect(off(wagon(t), path), `${map.presentation!.id} @${t}`).toBeLessThan(0.5);
        travelled += Math.hypot(wagon(t).x - last.x, wagon(t).y - last.y);
        last = wagon(t);
      }
      expect(travelled, `${map.presentation!.id}: the wagon gets well along its track`).toBeGreaterThan(length * 0.4);
    }
  });
});
