/**
 * The battle frame, drawn call by call. Real missions are played AI-vs-AI and every few
 * ticks the app's per-frame render path (battle effects, units, stains, flank arcs,
 * routes, alerts) draws into a recording surface. The digest of every call, its
 * arguments and the styles in force pins exactly what reaches the canvas, so work on
 * how a frame is drawn (allocation, caching) cannot change what it looks like.
 *
 * The digests also move when the battle itself plays differently (sim, AI, missions) or
 * when a frame is meant to look different; then re-pin them: run this file, check the
 * change is the intended one, and paste each received `{ digest, calls }` in place,
 * saying so in the PR. Arguments are hashed as raw floats from trig, so a Node/V8
 * upgrade may also move them.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { buildBoardView } from '../ai/view';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import type { SideId } from '../core/matchdef';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import { fitCamera, type Camera } from './camera';
import { BattleEffects } from './effects';
import { FogField } from './fog';
import { renderFlankArcs, renderFrame, renderRoutes, type Canvas2D } from './renderer';

/** A surface that folds every call, its arguments and the current styles into one digest. */
function tracer(): { ctx: Canvas2D; digest(): string; calls(): number } {
  const hash = createHash('sha256');
  let count = 0;
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  const record = (method: string, args: readonly number[]): void => {
    count++;
    hash.update(`${method}(${args.join(',')})${method === 'fill' || method === 'fillRect' ? `${fillStyle}/${lineWidth}` : ''}${method === 'stroke' ? `${strokeStyle}/${lineWidth}` : ''};`);
  };
  const ctx: Canvas2D = {
    get fillStyle() { return fillStyle; },
    set fillStyle(v: string) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v: number) { lineWidth = v; },
    fillRect: (x, y, w, h) => record('fillRect', [x, y, w, h]),
    beginPath: () => record('beginPath', []),
    arc: (x, y, r, a0, a1) => record('arc', [x, y, r, a0, a1]),
    moveTo: (x, y) => record('moveTo', [x, y]),
    lineTo: (x, y) => record('lineTo', [x, y]),
    fill: () => record('fill', []),
    stroke: () => record('stroke', []),
    setLineDash: (segments) => record('setLineDash', segments),
  };
  return { ctx, digest: () => hash.digest('hex').slice(0, 16), calls: () => count };
}

/** Plays `ticks` of a mission and draws a frame every `every` ticks the way the app's frame loop does. */
function traceMission(id: string, ticks: number, every: number, zoom: number, pixelRatio: number): { digest: string; calls: number } {
  const def = scenarioMatchDefinition(getScenario(id)!, 1, 'hard');
  const { sim, world } = createMatchSimulation(def);
  const session = new LockstepSession({ localPlayer: 'A' });
  const objectivesFor = objectivesForDef(def);
  const ai: Record<SideId, AiController> = {
    A: new AiController('A', { difficulty: 'hard', objectivesFor }),
    B: new AiController('B', { difficulty: 'hard', objectivesFor }),
  };
  const local: SideId = 'A';
  const fog = new FogField({ world, localTeam: local });
  const effects = new BattleEffects({
    localSide: local,
    isPrecious: (dot) => dot.side === local && dot.wild !== true && (dot.role === 'civilian' || dot.wounded === true),
  });
  const viewport = { width: Math.round(1440 * pixelRatio), height: Math.round(900 * pixelRatio) };
  const fit = fitCamera(world, viewport, 24);
  // Zoomed in on the middle of the map, as a player following the fight would be.
  const steady: Camera = {
    ...fit,
    scale: fit.scale * zoom,
    offsetX: viewport.width / 2 - (world.width / 2) * fit.scale * zoom,
    offsetY: viewport.height / 2 - (world.height / 2) * fit.scale * zoom,
  };
  const t = tracer();
  for (let tick = 0; tick < ticks && sim.getMatchResult() === null; tick++) {
    for (const player of LOCKSTEP_PLAYERS) {
      session.receiveTurn({ tick: session.currentTick, player, orders: ai[player]!.decide(buildBoardView(sim)) });
    }
    if (!session.advanceOne(sim, 1 / 60)) break;
    if (tick % every !== 0) continue;
    const time = tick / 60;
    const shake = effects.shakeOffset(time);
    const cam = { ...steady, offsetX: steady.offsetX + shake.x * pixelRatio, offsetY: steady.offsetY + shake.y * pixelRatio };
    fog.update(sim.dots, sim.capturePoints, sim.regions);
    effects.observe(sim, time, { canSee: (dot) => fog.shouldRender(dot) });
    renderFrame(t.ctx, sim, cam, viewport, fog, undefined, () => undefined, (at) => effects.drawStains(t.ctx, at), pixelRatio, def.map?.presentation?.id);
    renderFlankArcs(t.ctx, sim.dots, cam, fog, pixelRatio);
    effects.drawOver(t.ctx, cam, sim.dots, time, pixelRatio);
    effects.drawAlerts(t.ctx, cam, { x: 0, y: 40 * pixelRatio, width: viewport.width, height: viewport.height - 40 * pixelRatio }, sim.dots, time, pixelRatio);
    renderRoutes(t.ctx, sim.dots.filter((d) => d.side === local), cam);
  }
  return { digest: t.digest(), calls: t.calls() };
}

describe('battle frame drawing', () => {
  it('draws Castle, the biggest battle, exactly as before at whole-map zoom', () => {
    // Re-pinned: visible flank impacts now add amber crosses and formation tags.
    // WS4 moved Kingsgate to manoeuvre combat with smaller siege columns and later-shutting gates.
    // Re-pinned: the Kingsgate remake opens on all three roads at once, under the campaign pace.
    // Inset reserves wait ten seconds before marching unless ordered.
    // Re-pinned: reinforcements walk in from the map edge or out of a gate (arrivals); Kingsgate's AI match now lasts the full minute.
    // Re-pinned: Kingsgate's raiders leave their camps at 12 s and come down the roads to the bridges (playtest 5 focused).
    // Re-pinned for the pathing rework: ordered dots walk round cover and through their own company differently.
    // Re-pinned: Kingsgate's townsfolk fall one at a time (a loss pool), so more of the town stands and is drawn.
    // Re-pinned: committed routes are pencilled (swaying, uneven dashes, all routes in one stroke).
    expect(traceMission('castle', 3600, 3, 1, 1)).toEqual({ digest: 'eeb1e61d019982a9', calls: 1328173 });
  });

  it('draws Hillfort exactly as before zoomed in on a high-density phone screen', () => {
    // Re-pinned: visible flank impacts now add amber crosses and formation tags.
    // WS4 moved Varnholt to manoeuvre combat, so the battle it draws changed.
    // Re-pinned: minimum-size wheeled rams scale with phone DPR; simulation unchanged.
    // Re-pinned: Varnholt's pace remake (campaign pace, sorties every 20 s) plays a different first minute.
    // Rams wait before departure; inset reserves muster before marching.
    // Re-pinned: reinforcements walk in from the map edge (arrivals); shorter battering, lighter sorties.
    // Re-pinned for the pathing rework: ordered dots walk round cover and through their own company differently.
    // Re-pinned: Varnholt's sorties are riders, faster than foot.
    // Re-pinned: committed routes are pencilled (swaying, uneven dashes, all routes in one stroke).
    expect(traceMission('hillfort', 3600, 4, 2.5, 2.625)).toEqual({ digest: 'e01ffe72182db5a5', calls: 760246 });
  });

  it('draws Ridge, whose wounded raise loss alerts, exactly as before', () => {
    // Playtest 4: Ridge's parties come one pass at a time, relayed on the field clearing, with no flank party.
    // Re-pinned: reinforcements walk in from the map edge (arrivals); pursuits set off 3 s earlier.
    // Re-pinned for the pathing rework: ordered dots walk round cover and through their own company differently.
    // Re-pinned for the fun-audit redesign: the wounded walk on from the station, smaller chases, follow-ups to the thinnest pass.
    // Re-pinned: committed routes are pencilled (swaying, uneven dashes, all routes in one stroke).
    expect(traceMission('ridge', 3600, 2, 1.5, 1)).toEqual({ digest: 'ed6507eb7cd32c1d', calls: 391568 });
  });
});
