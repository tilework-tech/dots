import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parseMapData, spawnZonesOf } from '../core/index';
import type { MapData, MatchDefinition } from '../core/index';
import type { MoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { createMatchSimulation } from '../app/match';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { AiController } from './controller';
import { SinglePlayerDriver } from './driver';
import type { Simulation } from '../core/simulation';

/**
 * Closed-loop behavior tests for the AI playing the escort (payload) mode. Each drives
 * the real `Simulation` + `SinglePlayerDriver` + `LockstepSession` rails on the authored
 * escort map and asserts only what a player would observe — an objective-driven escort
 * AI advances the cart materially toward its goal (and strictly outpaces an idle
 * objective-less AI), and does so deterministically. The AI's planning interior is a
 * black box: no test inspects goals, postures, or objective lists.
 */

const DT = 1 / 60;
const SEED = 7;

function readEscortMap(): MapData {
  const result = parseMapData(readFileSync(fileURLToPath(new URL('../../maps/escort.json', import.meta.url)), 'utf8'));
  if (!result.ok) throw new Error(`failed to parse escort.json: ${result.reason}`);
  return result.map;
}

function escortDef(): MatchDefinition {
  const result = buildMatchDefinition({
    modeId: 'escort',
    seed: SEED,
    layout: { sides: 2, perSide: 1 },
    humanCount: 1,
    aiTier: 'hard',
    map: readEscortMap(),
  });
  if (!result.ok) throw new Error(`buildMatchDefinition failed: ${result.reason}`);
  // Isolate the escort planner over one leg; round orchestration has separate coverage.
  const { assault: _assault, ...leg } = result.def.ruleset!;
  return { ...result.def, ruleset: leg };
}

/** Hold a side's whole army still at its spawn zone, so the AI opponent plays uncontested. */
function idleAtSpawn(def: MatchDefinition, side: 'A' | 'B'): MoveOrder {
  const spawn = spawnZonesOf(def.map!).find((z) => z.side === side)!;
  return { owner: side, selection: { kind: 'all' }, path: [{ x: spawn.pos.x, y: spawn.pos.y }] };
}

/**
 * An escort match with the AI on side A (the cart's escorting side). `withObjectives`
 * toggles the mode's objective source: with it the AI escorts the cart; without it the
 * AI plans over the (empty) capture-point lane and idles — the control that proves the
 * escort behavior is doing the work.
 */
function buildEscort(withObjectives: boolean): { sim: Simulation; driver: SinglePlayerDriver } {
  const def = escortDef();
  const { sim } = createMatchSimulation(def);
  // localPlayer 'B' makes the AI side A (the escort attacker); the human side B idles.
  const session = new LockstepSession({ localPlayer: 'B' });
  const controller = new AiController('A', {
    difficulty: 'hard',
    objectivesFor: withObjectives ? objectivesForDef(def) : undefined,
  });
  const driver = new SinglePlayerDriver(session, controller);
  driver.queueOrder(idleAtSpawn(def, 'B'));
  return { sim, driver };
}

function cartProgress(sim: Simulation): number {
  return sim.payloads[0]!.progress;
}

describe('AI objective planning — Escort', () => {
  it('escorts the cart to its goal and wins, pushing it further than an idle objective-less AI', () => {
    // With the escort objective the AI keeps its force massed on the creeping cart and
    // rides it all the way to the goal (winning by escort). Without it, the army's initial
    // muster order carries it through the cart toward map centre and then stalls there, so
    // the cart is left short and no side wins — the control that proves the escort objective
    // is doing the work, not the incidental march.
    const escort = buildEscort(true);
    for (let t = 0; t < 2500 && escort.sim.getMatchResult() === null; t++) escort.driver.runFrame(escort.sim, DT, 1);

    const control = buildEscort(false);
    for (let t = 0; t < 2500 && control.sim.getMatchResult() === null; t++) control.driver.runFrame(control.sim, DT, 1);

    expect(escort.sim.getMatchResult()?.winner).toBe('A');
    expect(cartProgress(escort.sim)).toBeGreaterThan(cartProgress(control.sim));
  });

  it('escorts the cart deterministically (two identical runs match tick-for-tick)', () => {
    const run = (): string => {
      const { sim, driver } = buildEscort(true);
      for (let t = 0; t < 800; t++) driver.runFrame(sim, DT, 1);
      // A live escort must actually be pushing the cart, so this guards the escort
      // planner's determinism — not a frozen or idle scene.
      expect(cartProgress(sim)).toBeGreaterThan(0);
      const dots = sim.dots
        .filter((d) => d.side === 'A')
        .map((d) => `${d.id}:${String(d.pos.x)}:${String(d.pos.y)}:${String(d.hp)}`)
        .join('|');
      return `${dots} cart=${String(cartProgress(sim))}`;
    };

    expect(run()).toBe(run());
  });
});
