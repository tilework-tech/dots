import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { createFlag } from '../core/flag';
import { Simulation } from '../core/simulation';
import type { Ruleset } from '../core/ruleset';
import { fitCamera, worldToScreen } from './camera';
import { FogField } from './fog';
import { renderFlags, renderFrame, renderMapCounters, renderRegions, renderSightRings } from './renderer';
import type { Canvas2D } from './renderer';

function surface(): { ctx: Canvas2D; text: string[]; rects: number[][]; arcs: number[][] } {
  const text: string[] = [], rects: number[][] = [], arcs: number[][] = [];
  return { text, rects, arcs, ctx: {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    fillText: value => text.push(value), fillRect: (...args) => rects.push(args), arc: (...args) => arcs.push(args),
    beginPath() {}, moveTo() {}, lineTo() {}, fill() {}, stroke() {}, setLineDash() {},
  } };
}

describe('public mission feedback', () => {
  it('draws persistent burn progress and notices through the existing public region overlay pass', () => {
    const data: Ruleset = { timers: [{ id: 'burn', kind: 'clock', startTicks: 480 }], triggers: [{ id: 'news', when: 'everyTick', conditions: [], effects: [{ kind: 'notify', text: 'Arsonists are out for the church' }], once: true, enabled: true }], hud: { regionTimerBars: [{ regionId: 'mill', timerId: 'burn', label: 'Mill' }] } };
    const sim = new Simulation({ reinforcementPool: 0, world: { width: 200, height: 100 }, regions: [{ kind: 'region', id: 'mill', shape: 'circle', pos: { x: 100, y: 50 }, radius: 10 }], ruleset: data });
    sim.step(1 / 60);
    const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 });
    const fog = new FogField({ localTeam: 'A', world: { width: 200, height: 100 } });
    const ground = surface(), overlay = surface();
    renderFrame(ground.ctx, sim, cam, { width: 800, height: 400 }, fog);
    renderRegions(overlay.ctx, sim.regions, cam);
    expect(overlay.text).toContain('Arsonists are out for the church');
    expect(overlay.text.some(t => /Mill.*8/.test(t))).toBe(true);
    expect(overlay.rects.length).toBeGreaterThan(0);
  });

  it('draws plans as a document silhouette while ordinary CTF flags retain their marker', () => {
    const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 });
    const plans = surface(), ordinary = surface();
    renderFlags(plans.ctx, [createFlag({ id: 'plans', side: 'B', home: { x: 100, y: 50 } })], cam);
    renderFlags(ordinary.ctx, [createFlag({ id: 'red', side: 'B', home: { x: 100, y: 50 } })], cam);
    expect(plans.arcs).toHaveLength(0);
    expect(ordinary.arcs.length).toBeGreaterThan(0);
  });

  it('reveals only the attacker making contact with an escorted civilian, then hides it when contact ends', () => {
    const fog = new FogField({ localTeam: 'A', world: { width: 200, height: 100 }, visionRadius: 0 });
    const ram = createDot({ id: 1, side: 'A', role: 'civilian', pos: { x: 100, y: 50 } });
    const attacker = createDot({ id: 2, side: 'B', pos: { x: 102, y: 50 } });
    const far = createDot({ id: 3, side: 'B', pos: { x: 120, y: 50 } });
    const sim = new Simulation({ reinforcementPool: 0 });
    sim.addDot(ram); sim.addDot(attacker); sim.addDot(far);
    sim.step(1 / 60);
    fog.update([ram, attacker, far]);
    expect(fog.shouldRender(attacker)).toBe(true);
    expect(fog.shouldRender(far)).toBe(false);
    attacker.pos = { x: 120, y: 60 };
    fog.update([ram, attacker, far]);
    expect(fog.shouldRender(attacker)).toBe(false);
  });

  it('remembers a watchman ring at its last seen position without revealing its hidden movement', () => {
    const fog = new FogField({ localTeam: 'A', world: { width: 200, height: 100 }, visionRadius: 20 });
    const scout = createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } });
    const watch = createDot({ id: 2, entityId: 'watch', side: 'B', pos: { x: 100, y: 55 } });
    const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 });
    const rings = [{ entityId: 'watch', radius: 14, watches: 'A' }];
    fog.update([scout, watch]);
    renderSightRings(surface().ctx, [scout, watch], rings, cam, fog);
    scout.pos = { x: 10, y: 50 }; watch.pos = { x: 150, y: 55 };
    fog.update([scout, watch]);
    const unseen = surface();
    renderSightRings(unseen.ctx, [scout, watch], rings, cam, fog);
    expect(unseen.arcs).toHaveLength(1);
    expect(unseen.arcs[0]!.slice(0, 2)).toEqual([400, 220]);
    expect(fog.shouldRender(watch)).toBe(false);
  });
});


type PaintedPanel = { x: number; y: number; width: number; height: number; style: string };
type PaintedLabel = { text: string; x: number; y: number; font: string; style: string };

/** Record the canvas boundary in CSS pixels, including the ink in force for each draw. */
function feedbackLayout(
  cssViewport: { width: number; height: number },
  pixelRatio: number,
  anchors: { label: string; x: number; y: number }[],
  notices: string[],
  world = { width: 448, height: 260 },
  padding = 48,
  keepClear: { x: number; y: number; width: number; height: number }[] = [],
) {
  const regions = anchors.map(a => ({ kind: 'region' as const, id: a.label, shape: 'circle' as const, pos: { x: a.x, y: a.y }, radius: 6 }));
  const data: Ruleset = {
    timers: anchors.map(a => ({ id: a.label, kind: 'clock' as const, startTicks: 480 })),
    triggers: [{ id: 'news', when: 'everyTick', conditions: [], effects: notices.map(text => ({ kind: 'notify' as const, text })), once: true, enabled: true }],
    hud: { regionTimerBars: anchors.map(a => ({ regionId: a.label, timerId: a.label, label: a.label })) },
  };
  const sim = new Simulation({ reinforcementPool: 0, world, regions, ruleset: data });
  sim.step(1 / 60);
  const viewport = { width: cssViewport.width * pixelRatio, height: cssViewport.height * pixelRatio };
  const cam = fitCamera(world, viewport, padding * pixelRatio);
  const fog = new FogField({ localTeam: 'A', world });
  const overlay = surface();
  const panels: PaintedPanel[] = [], labels: PaintedLabel[] = [];
  overlay.ctx.fillRect = (x, y, width, height) => {
    if (height / pixelRatio >= 20) panels.push({ x: x / pixelRatio, y: y / pixelRatio, width: width / pixelRatio, height: height / pixelRatio, style: overlay.ctx.fillStyle });
  };
  overlay.ctx.fillText = (text, x, y) => labels.push({ text, x: x / pixelRatio, y: y / pixelRatio, font: overlay.ctx.font ?? '', style: overlay.ctx.fillStyle });
  renderFrame(surface().ctx, sim, cam, viewport, fog, undefined, undefined, undefined, pixelRatio);
  renderRegions(overlay.ctx, sim.regions, cam, undefined, undefined, { keepClear: keepClear.map(r => ({ x: r.x * pixelRatio, y: r.y * pixelRatio, width: r.width * pixelRatio, height: r.height * pixelRatio })) });
  return { panels, labels, projected: anchors.map(a => {
    const p = worldToScreen(cam, a);
    return { label: a.label, x: p.x / pixelRatio, y: p.y / pixelRatio };
  }) };
}

function expectReadablePanels(layout: ReturnType<typeof feedbackLayout>, viewport: { width: number; height: number }, ratio: number, count: number): void {
  expect(layout.panels).toHaveLength(count);
  for (let i = 0; i < layout.panels.length; i++) {
    const panel = layout.panels[i]!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.y).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(viewport.width);
    expect(panel.y + panel.height).toBeLessThanOrEqual(viewport.height);
    for (const other of layout.panels.slice(i + 1)) {
      const overlapWidth = Math.min(panel.x + panel.width, other.x + other.width) - Math.max(panel.x, other.x);
      const overlapHeight = Math.min(panel.y + panel.height, other.y + other.height) - Math.max(panel.y, other.y);
      expect(overlapWidth > 0 && overlapHeight > 0).toBe(false);
    }
  }
  for (const anchor of layout.projected) {
    const label = layout.labels.find(t => t.text.startsWith(`${anchor.label} · fire `))!;
    expect(label).toBeDefined();
    expect(Number(/([\d.]+)px/.exec(label.font)?.[1]) / ratio).toBeGreaterThanOrEqual(12);
    expect(Math.abs(label.x - anchor.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(label.y - anchor.y)).toBeLessThan(100);
    expect(layout.panels.some(p => label.x >= p.x && label.x <= p.x + p.width && label.y >= p.y && label.y <= p.y + p.height && p.width >= 112)).toBe(true);
  }
}

describe('mission feedback placement', () => {
  it.each([{ width: 844, height: 390 }, { width: 1280, height: 800 }])('keeps Millford burn panels clear of each other and both wrapped notices at $width×$height', viewport => {
    const anchors = [{ label: 'Mill', x: 214, y: 42 }, { label: 'Wharf', x: 270, y: 58 }, { label: 'Church', x: 305, y: 196 }];
    const notices = ['Arsonists are out for the church — hurry a few men over before they burn it down', 'A fresh company is up at the road — take it under your orders'];
    const normal = feedbackLayout(viewport, 1, anchors, notices);
    const retina = feedbackLayout(viewport, 2, anchors, notices);
    expectReadablePanels(normal, viewport, 1, 5);
    expectReadablePanels(retina, viewport, 2, 5);
    expect(retina.panels).toEqual(normal.panels);
    expect(retina.labels.map(({ font: _font, ...label }) => label)).toEqual(normal.labels.map(({ font: _font, ...label }) => label));
    for (const notice of notices) expect(normal.labels.map(t => t.text).join(' ')).toContain(notice);
  });

  it('finds room for three unsorted crowded panels near the bottom without moving any offscreen', () => {
    const viewport = { width: 400, height: 300 };
    const anchors = [{ label: 'Lower', x: 200, y: 258 }, { label: 'Upper', x: 200, y: 216 }, { label: 'Middle', x: 200, y: 238 }];
    for (const ratio of [1, 2]) expectReadablePanels(feedbackLayout(viewport, ratio, anchors, [], viewport, 0), viewport, ratio, 3);
  });

  it.each([
    { shape: 'desktop', viewport: { width: 1280, height: 800 }, box: { x: 360, y: 60, width: 560, height: 88 } },
    { shape: 'landscape phone', viewport: { width: 844, height: 390 }, box: { x: 162, y: 48, width: 520, height: 70 } },
    { shape: 'reduced height', viewport: { width: 1280, height: 500 }, box: { x: 380, y: 48, width: 520, height: 70 } },
  ])('stacks two gate warnings and a countdown clear of an open dialogue box ($shape)', ({ viewport, box }) => {
    const notices = ['A ram is battering the east gate', 'A ram is battering the north gate'];
    const anchors = [{ label: 'Gate', x: 224, y: 12 }];
    for (const ratio of [1, 3]) {
      const layout = feedbackLayout(viewport, ratio, anchors, notices, undefined, 48, [box]);
      expectReadablePanels(layout, viewport, ratio, 3);
      for (const panel of layout.panels) {
        const overlapWidth = Math.min(panel.x + panel.width, box.x + box.width) - Math.max(panel.x, box.x);
        const overlapHeight = Math.min(panel.y + panel.height, box.y + box.height) - Math.max(panel.y, box.y);
        expect(overlapWidth > 0 && overlapHeight > 0, `panel at y ${panel.y} under the box`).toBe(false);
      }
      for (const notice of notices) {
        const label = layout.labels.find(t => t.text === notice)!;
        expect(label.y).toBeGreaterThan(box.y + box.height);
        expect(label.y).toBeLessThan(box.y + box.height + 80);
        const panel = layout.panels.find(p => label.y >= p.y && label.y <= p.y + p.height && label.x >= p.x && label.x <= p.x + p.width)!;
        expect(panel.width, 'a short warning covers only its own text').toBeLessThanOrEqual(notice.length * 7 + 32);
      }
    }
  });

  it('keeps notices in their place under the top bar when nothing is to be kept clear', () => {
    const layout = feedbackLayout({ width: 1280, height: 800 }, 1, [], ['A ram is battering the east gate']);
    expect(layout.panels[0]!.y).toBe(52);
  });

  // No objective strip: each counter is written over the place it counts.
  it('writes each objective counter just above its place on the map', () => {
    const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 });
    const drawn: { text: string; x: number; y: number }[] = [];
    const s = surface();
    s.ctx.fillText = (text, x, y) => drawn.push({ text, x, y });
    renderMapCounters(s.ctx, [
      { text: 'lost 1 / 4', level: 'warn', loses: true, ring: { pos: { x: 50, y: 50 }, radius: 10 } },
      { text: 'by Tam 2 / 2', level: 'calm', loses: false, ring: { pos: { x: 150, y: 50 }, radius: 6 } },
    ], cam, 1);
    const at = (pos: { x: number; y: number }) => worldToScreen(cam, pos);
    const lost = drawn.find(d => d.text === 'lost 1 / 4')!, tam = drawn.find(d => d.text === 'by Tam 2 / 2')!;
    expect(lost.x).toBeCloseTo(at({ x: 50, y: 50 }).x);
    expect(lost.y).toBeLessThan(at({ x: 50, y: 40 }).y);
    expect(tam.x).toBeCloseTo(at({ x: 150, y: 50 }).x);
    expect(tam.y).toBeLessThan(at({ x: 150, y: 44 }).y);
  });

  it('stacks counters that share a place instead of drawing one over the other', () => {
    const cam = fitCamera({ width: 200, height: 100 }, { width: 800, height: 400 });
    const drawn: { text: string; y: number }[] = [];
    const s = surface();
    s.ctx.fillText = (text, _x, y) => drawn.push({ text, y });
    const ring = { pos: { x: 100, y: 50 }, radius: 10 };
    renderMapCounters(s.ctx, [{ text: 'a 1 / 2', level: 'calm', loses: false, ring }, { text: 'b 0 / 3', level: 'danger', loses: true, ring }], cam, 1);
    const [a, b] = ['a 1 / 2', 'b 0 / 3'].map(t => drawn.find(d => d.text === t)!.y);
    expect(Math.abs(a! - b!)).toBeGreaterThanOrEqual(12);
  });
});
