/**
 * The skirmish reinforcements setting end to end: the default every skirmish mode
 * plays at, the choices the setup builder applies, unlimited reinforcements in the
 * sim, the AI and the HUD, the saved preference, and that the choice travels in the
 * serialized match definition so lockstep peers and replays rebuild the same match.
 */
import { describe, expect, it } from 'vitest';
import { buildMatchDefinition, objectivesForDef, soloMatchDefinition } from './setup';
import { createMatchSimulation } from './match';
import { AiController } from '../ai/controller';
import { buildBoardView } from '../ai/view';
import { campaignRatio } from '../ai/perception';
import { applyMoveOrder } from '../input/order';
import { AUTHORED_MODES, listAuthoredMaps } from '../core/authored-maps';
import {
  DEFAULT_REINFORCEMENTS,
  DEFAULT_TUNING,
  parseReinforcementChoice,
  REINFORCEMENT_CHOICES,
  reinforcementLabel,
  reinforcementPoolFor,
  roomReinforcementsText,
  SKIRMISH_TUNING,
  withReinforcements,
} from '../core/index';
import type { MatchDefinition, ReinforcementChoice } from '../core/index';
import { hudRules, reserveText } from '../render/hud';
import { parseSetupPreferences, serializeSetupPreferences } from '../menu/preferences';
import { getScenario, listScenarios } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { migrateRunStart } from '../logging/migrate';
import { LOG_VERSION } from '../logging/events';
import type { RunStartEvent } from '../logging/events';

const solo = (modeId: string, reinforcements?: ReinforcementChoice): MatchDefinition => {
  const built = soloMatchDefinition(modeId, 7, 'medium', undefined, undefined, undefined, reinforcements);
  if (!built.ok) throw new Error(built.reason);
  return built.def;
};

/** Run a match AI against AI for `ticks`, applying orders directly, and return the sim. */
function play(def: MatchDefinition, ticks: number) {
  const { sim } = createMatchSimulation(def);
  const objectivesFor = objectivesForDef(def);
  const ai = ['A', 'B'].map((side) => new AiController(side, { difficulty: 'hard', skirmish: true, objectivesFor }));
  for (let t = 0; t < ticks && sim.getMatchResult() === null; t++) {
    for (const c of ai) for (const order of c.decide(buildBoardView(sim))) applyMoveOrder(sim.dots, order, sim.navGrid);
    sim.step(1 / 60);
  }
  return sim;
}

describe('reinforcements setting', () => {
  it('offers 50, 100, 250 and Unlimited, defaulting to 100', () => {
    expect(REINFORCEMENT_CHOICES.map(reinforcementLabel)).toEqual(['50 per side', '100 per side', '250 per side', 'Unlimited']);
    expect(DEFAULT_REINFORCEMENTS).toBe(100);
  });

  it('gives every skirmish mode 100 reinforcements a side by default', () => {
    for (const modeId of AUTHORED_MODES) {
      for (const map of listAuthoredMaps(modeId)) {
        const built = buildMatchDefinition({ modeId, mapId: map.id, seed: 7, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'easy' });
        if (!built.ok) throw new Error(built.reason);
        const { sim } = createMatchSimulation(built.def);
        expect([modeId, sim.getPool('A'), sim.getPool('B')]).toEqual([modeId, 100, 100]);
      }
    }
  });

  it('applies the chosen pool to both sides', () => {
    for (const choice of [50, 250] as const) {
      const { sim } = createMatchSimulation(solo('ctf', choice));
      expect([sim.getPool('A'), sim.getPool('B')]).toEqual([choice, choice]);
    }
  });

  it('leaves campaign missions on their authored pools', () => {
    expect(DEFAULT_TUNING.reinforcementPool).toBe(40);
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const def = scenarioMatchDefinition(scenario, 7, 'medium');
      expect(def.tuning.unlimitedReinforcements).toBeUndefined();
      for (const side of def.sides) {
        expect([id, reinforcementPoolFor(def.tuning, side.id)]).toEqual([id, scenario.forces[side.id]?.reinforcementPool ?? DEFAULT_TUNING.reinforcementPool]);
      }
    }
  });

  it('a numbered choice replaces per-side pools but keeps the rest of a side\'s forces', () => {
    const tuning = withReinforcements({ ...SKIRMISH_TUNING, sideForces: { A: { armySize: 10, reinforcementPool: 5 } } }, 250);
    expect(tuning.sideForces).toEqual({ A: { armySize: 10 } });
    expect(reinforcementPoolFor(tuning, 'A')).toBe(250);
    expect(withReinforcements(withReinforcements(SKIRMISH_TUNING, 'unlimited'), 50).unlimitedReinforcements).toBeUndefined();
  });

  it('accepts only offered choices from storage or the wire', () => {
    expect(REINFORCEMENT_CHOICES.map(parseReinforcementChoice)).toEqual(REINFORCEMENT_CHOICES);
    for (const bad of ['100', 99, 1e9, Infinity, null, undefined, 'Unlimited', {}]) expect(parseReinforcementChoice(bad)).toBeNull();
  });

  it('tells both online players the room\'s setting', () => {
    for (const count of REINFORCEMENT_CHOICES) {
      const text = roomReinforcementsText(count);
      expect(text).toContain(String(count));
      expect(text).toMatch(/each side|both sides/i);
    }
  });
});

describe('unlimited reinforcements', () => {
  it('is a JSON-safe flag, so the synced definition carries it without a huge number', () => {
    const def = solo('linear-cp', 'unlimited');
    const wire = JSON.stringify(def);
    expect(def.tuning.unlimitedReinforcements).toBe(true);
    expect(JSON.stringify(def.tuning)).not.toMatch(/Infinity|null|e\+/);
    expect(JSON.parse(wire)).toEqual(def);
  });

  it('never runs out and never grounds a side out, even when every soldier keeps dying', () => {
    const def = solo('linear-cp', 'unlimited');
    const { sim } = createMatchSimulation(def);
    let deaths = 0;
    for (let t = 0; t < 120 * 60; t++) {
      // Strike down the whole of side A every half second: far more deaths than any finite pool.
      if (t % 30 === 0) for (const d of sim.dots) if (d.side === 'A' && d.hp > 0) { d.hp = 0; deaths++; }
      sim.step(1 / 60);
      expect(sim.getMatchResult()?.reason).not.toBe('groundOut');
    }
    expect(deaths).toBeGreaterThan(250);
    expect(sim.getPool('A')).toBe(Infinity);
    expect(sim.dots.some((d) => d.side === 'A')).toBe(true);
  });

  it('the same side at 50 does ground out under the same losses', () => {
    const { sim } = createMatchSimulation(solo('linear-cp', 50));
    for (let t = 0; t < 120 * 60 && sim.getMatchResult() === null; t++) {
      if (t % 30 === 0) for (const d of sim.dots) if (d.side === 'A') d.hp = 0;
      sim.step(1 / 60);
    }
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'groundOut' });
  });

  it.each(AUTHORED_MODES)('%s still ends: by its objective or its time limit', (modeId) => {
    // Every soldier on both sides is struck down every second, so nothing is ever captured
    // or scored for long; only the clock can end it.
    const def = solo(modeId, 'unlimited');
    const { sim } = createMatchSimulation(def);
    const limit = (def.tuning.timeLimit + 30 * 60) * 60;
    let t = 0;
    for (; t < limit && sim.getMatchResult() === null; t++) {
      if (t % 60 === 0) for (const d of sim.dots) d.hp = 0;
      sim.step(1 / 60);
    }
    expect(sim.getMatchResult()).not.toBeNull();
  }, 120_000);

  it('ends King of the Hill at its time limit (the buzzer), however the hill is held', () => {
    const def = solo('koth', 'unlimited');
    def.tuning.timeLimit = 20;
    const rebuilt = buildMatchDefinition({ modeId: 'koth', seed: 7, layout: { sides: 2, perSide: 1 }, humanCount: 0, aiTier: 'hard', tuning: def.tuning });
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    const sim = play(rebuilt.def, 40 * 60);
    expect(sim.getMatchResult()?.reason).toBe('buzzer');
  }, 60_000);

  it('shows an infinity mark for the reserves, never a number', () => {
    const def = solo('linear-cp', 'unlimited');
    expect(hudRules(def).reserves).toEqual(['A', 'B']);
    expect(reserveText(Infinity)).toBe('∞');
    expect(reserveText(100)).toBe('100');
  });

  it('keeps the AI\'s force balance a number, weighing only the living when both sides are endless', () => {
    const { sim } = createMatchSimulation(solo('linear-cp', 'unlimited'));
    const view = buildBoardView(sim);
    expect(campaignRatio(view, 'A')).toBeCloseTo(1, 6);
    for (const d of sim.dots) if (d.side === 'A' && d.id % 2 === 0) d.hp = 0;
    expect(Number.isFinite(campaignRatio(buildBoardView(sim), 'B'))).toBe(true);
    expect(campaignRatio(buildBoardView(sim), 'B')).toBeLessThan(1);
  });

  it('plays identically on two peers that rebuild the match from the serialized definition', () => {
    const wire = JSON.stringify(solo('domination', 'unlimited'));
    const a = play(JSON.parse(wire) as MatchDefinition, 90 * 60);
    const b = play(JSON.parse(wire) as MatchDefinition, 90 * 60);
    const state = (sim: typeof a) => JSON.stringify(sim.dots.map((d) => [d.id, d.side, d.pos.x, d.pos.y, d.hp]));
    expect(state(a)).toBe(state(b));
    expect(a.getLostCount('A') + a.getLostCount('B')).toBeGreaterThan(0);
  }, 60_000);
});

describe('old replays', () => {
  it('a recorded skirmish from before the setting keeps its finite pool of 44', () => {
    const def = solo('linear-cp');
    def.tuning = { ...def.tuning, reinforcementPool: 44 };
    delete def.tuning.unlimitedReinforcements;
    const header: RunStartEvent = JSON.parse(JSON.stringify({ type: 'run_start', runId: 'old', mode: 'solo', difficulty: 'hard', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: def }));
    const { sim } = createMatchSimulation(migrateRunStart(header).matchDef);
    expect([sim.getPool('A'), sim.getPool('B')]).toEqual([44, 44]);
  });

  it('a legacy flat-config header stays finite', () => {
    const header = migrateRunStart({ type: 'run_start', runId: 'old', mode: 'solo', seed: 7, difficulty: 'hard', localTeam: 'A', version: 1, wallClock: 0, config: { reinforcementPool: 40, respawnDelay: 3, captureRate: 0.15, timeLimit: 120, armySize: 8, startSpacing: 2.2 } });
    expect(header.matchDef.tuning.unlimitedReinforcements).toBeUndefined();
    expect(createMatchSimulation(header.matchDef).sim.getPool('A')).toBe(40);
  });
});

describe('saved setting', () => {
  it('defaults to 100 and remembers the last choice, Unlimited included', () => {
    expect(parseSetupPreferences(null).reinforcements).toBe(100);
    for (const choice of REINFORCEMENT_CHOICES) {
      const saved = serializeSetupPreferences({ ...parseSetupPreferences(null), reinforcements: choice });
      expect(parseSetupPreferences(saved).reinforcements).toBe(choice);
    }
    expect(parseSetupPreferences(JSON.stringify({ reinforcements: 7 })).reinforcements).toBe(100);
  });
});
