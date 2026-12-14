import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createDot, parseMapData, Simulation } from '../core/index';
import type { CreateFlagParams, MapData, MatchDefinition, Region } from '../core/index';
import { ctfObjectives } from '../core/objective';
import type { MoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { createMatchSimulation } from '../app/match';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { AiController } from './controller';
import { SinglePlayerDriver } from './driver';

/**
 * Closed-loop behavior tests for the AI playing capture-the-flag. Each drives the real
 * `Simulation` + `SinglePlayerDriver` + `LockstepSession` rails on the authored ctf map
 * and asserts only what a player would observe — an objective-driven flag AI fetches the
 * enemy flag and delivers it home for a capture (where an idle objective-less AI never
 * does), and does so deterministically. The AI's planning interior is a black box: no
 * test inspects goals, postures, or objective lists.
 */

const DT = 1 / 60;
const SEED = 7;
/** Ample headroom for a fetch-and-deliver round trip (~295 units) by the AI blob. */
const CAPTURE_BUDGET_TICKS = 6000;

function readCtfMap(): MapData {
  const result = parseMapData(readFileSync(fileURLToPath(new URL('../../maps/ctf.json', import.meta.url)), 'utf8'));
  if (!result.ok) throw new Error(`failed to parse ctf.json: ${result.reason}`);
  return result.map;
}

function ctfDefFrom(map: MapData): MatchDefinition {
  const result = buildMatchDefinition({
    modeId: 'ctf',
    seed: SEED,
    layout: { sides: 2, perSide: 1 },
    humanCount: 1,
    aiTier: 'hard',
    map,
  });
  if (!result.ok) throw new Error(`buildMatchDefinition failed: ${result.reason}`);
  return result.def;
}

function ctfDef(): MatchDefinition {
  return ctfDefFrom(readCtfMap());
}

/**
 * Hold side B's whole army in its own back corner, well away from its flag (home 170,50)
 * and off the y≈50 fetch/deliver lane, so the AI on side A grabs the enemy flag and
 * delivers it uncontested — the "opponent idles" control the escort test uses, adapted to
 * ctf (where a flag sits on top of its owner's spawn, so idling at spawn would not clear
 * the lane).
 */
function idleFarFromFlag(): MoveOrder {
  return { owner: 'B', selection: { kind: 'all' }, path: [{ x: 185, y: 92 }] };
}

function capturesOf(sim: Simulation, side: 'A' | 'B'): number {
  return sim.getMatchStatus().flagCaptures.find((f) => f.side === side)?.captures ?? 0;
}

/**
 * A ctf match with the AI on side A (which must fetch side B's flag and deliver it to
 * base-A). `withObjectives` toggles the mode's objective source: with it the AI plays the
 * flag brain; without it the AI plans over the (empty) capture-point lane and idles — the
 * control that proves the flag behavior is doing the work.
 */
function buildCtfMatch(
  def: MatchDefinition,
  withObjectives: boolean,
  humanOrder: MoveOrder,
): { sim: Simulation; driver: SinglePlayerDriver } {
  const { sim } = createMatchSimulation(def);
  // localPlayer 'B' makes the AI side A; the human side B is scripted by `humanOrder`.
  const session = new LockstepSession({ localPlayer: 'B' });
  const controller = new AiController('A', {
    difficulty: 'hard',
    objectivesFor: withObjectives ? objectivesForDef(def) : undefined,
  });
  const driver = new SinglePlayerDriver(session, controller);
  driver.queueOrder(humanOrder);
  return { sim, driver };
}

function buildCtf(withObjectives: boolean): { sim: Simulation; driver: SinglePlayerDriver } {
  // The AI is side A (the flag attacker); the human side B idles.
  return buildCtfMatch(ctfDef(), withObjectives, idleFarFromFlag());
}

/** Run until side A scores a capture or the budget runs out; returns the ticks consumed. */
function runToCapture(rig: { sim: Simulation; driver: SinglePlayerDriver }): number {
  let t = 0;
  for (; t < CAPTURE_BUDGET_TICKS && capturesOf(rig.sim, 'A') < 1; t++) rig.driver.runFrame(rig.sim, DT, 1);
  return t;
}

describe('AI objective planning — Capture the Flag', () => {
  it('fetches the enemy flag and delivers it for a capture, where an idle objective-less AI does not', () => {
    // With the flag objective the AI drives its force onto side B's flag, carries it back
    // to base-A, and scores. Without it, the army plans over an empty capture-point lane
    // and never approaches the flag — the control that proves the flag objective is doing
    // the work, not an incidental march.
    const flag = buildCtf(true);
    runToCapture(flag);

    const control = buildCtf(false);
    for (let t = 0; t < CAPTURE_BUDGET_TICKS; t++) control.driver.runFrame(control.sim, DT, 1);

    expect(capturesOf(flag.sim, 'A')).toBeGreaterThanOrEqual(1);
    expect(capturesOf(control.sim, 'A')).toBe(0);
    // The idle control never even picks up the enemy flag — a true no-fetch baseline, so the
    // captures come from the flag brain's fetch-and-deliver, not an incidental march.
    expect(control.sim.flags.find((f) => f.side === 'B')!.carrier).toBeNull();
  });

  it('plays capture-the-flag deterministically (two identical runs match tick-for-tick)', () => {
    const run = (): string => {
      const rig = buildCtf(true);
      runToCapture(rig);
      // A live flag AI must have actually scored, so this guards the flag planner's
      // determinism — not a frozen or idle scene.
      expect(capturesOf(rig.sim, 'A')).toBeGreaterThanOrEqual(1);
      const dots = rig.sim.dots
        .filter((d) => d.side === 'A')
        .map((d) => `${d.id}:${String(d.pos.x)}:${String(d.pos.y)}:${String(d.hp)}`)
        .join('|');
      return `${dots} caps=${String(capturesOf(rig.sim, 'A'))}`;
    };

    expect(run()).toBe(run());
  });
});

/**
 * Closed-loop defense tests. These build a bare ctf-flavoured `Simulation` directly (like the
 * flag sim tests) rather than through the authored map, because on the corridor map an "idle"
 * AI still musters at map center and incidentally blocks/reclaims — a confounded control. Here
 * every position is controlled: a side-A squad, a lone far-corner side-B dot so side B is never
 * ground-out (an empty ruleset makes ground-out the only match end, which that dot prevents),
 * the given flags/regions, and optional side-B thieves seeded on a flag to grab and hold it.
 * Side B is never ordered, so its dots hold where seeded; only the side-A AI acts. Assertions
 * read only observable state (flag `carrier`/`returnTimer`, capture counts), never the AI's
 * planning interior.
 */
const SQUAD_OFFSETS = [
  { x: 0, y: 0 },
  { x: 3, y: 0 },
  { x: -3, y: 0 },
  { x: 0, y: 3 },
  { x: 0, y: -3 },
  { x: 3, y: 3 },
];

/** Long enough that an unattended dropped flag cannot auto-return within a defensive budget. */
const DEFENSE_RETURN_TICKS = 8000;
const DEFENSE_BUDGET_TICKS = 1500;
/** The side-A squad's default rest position; the enemy contact range is ~2 units, so a dot
 * dozens of units away never engages until the AI marches it in. */
const SQUAD_HOME = { x: 20, y: 50 };
/** Side A's dropped flag, off to the side of the squad so an idle army never wanders onto it. */
const DROPPED_FLAG_POS = { x: 60, y: 22 };
/** Where side A's flag rests (and a thief grabs it) in the chase scenario. */
const FLAG_HOME = { x: 60, y: 50 };

interface DefenseScenario {
  flags: CreateFlagParams[];
  withObjectives: boolean;
  regions?: Region[];
  squadHome?: { x: number; y: number };
  thieves?: { x: number; y: number }[];
}

function buildCtfDefense(scenario: DefenseScenario): { sim: Simulation; driver: SinglePlayerDriver } {
  const squadHome = scenario.squadHome ?? SQUAD_HOME;
  const sim = new Simulation({
    sides: ['A', 'B'],
    flags: scenario.flags,
    regions: scenario.regions ?? [],
    world: { width: 200, height: 100 },
    ruleset: { timers: [], triggers: [] },
  });
  let id = 1;
  for (const off of SQUAD_OFFSETS) {
    sim.addDot(createDot({ id: id++, side: 'A', pos: { x: squadHome.x + off.x, y: squadHome.y + off.y } }));
  }
  // A far-corner side-B dot keeps side B alive so the match never ends by ground-out.
  sim.addDot(createDot({ id: 200, side: 'B', pos: { x: 195, y: 95 } }));
  let thiefId = 201;
  for (const t of scenario.thieves ?? []) sim.addDot(createDot({ id: thiefId++, side: 'B', pos: { x: t.x, y: t.y } }));

  const session = new LockstepSession({ localPlayer: 'B' });
  const controller = new AiController('A', {
    difficulty: 'hard',
    objectivesFor: scenario.withObjectives ? ctfObjectives : undefined,
  });
  // Side B is never ordered → its dots hold where seeded (a thief keeps the flag it grabs).
  return { sim, driver: new SinglePlayerDriver(session, controller) };
}

function ownFlag(sim: Simulation): { carrier: number | null; returnTimer: number } {
  return sim.flags.find((f) => f.side === 'A')!;
}

function stepRig(rig: { sim: Simulation; driver: SinglePlayerDriver }, ticks: number): void {
  for (let t = 0; t < ticks; t++) rig.driver.runFrame(rig.sim, DT, 1);
}

function droppedOwnFlag(): CreateFlagParams[] {
  return [
    { id: 'flag-A', home: { x: 30, y: 50 }, side: 'A', goalRegionId: 'base-A', radius: 3, returnTicks: DEFENSE_RETURN_TICKS, dropped: DROPPED_FLAG_POS },
  ];
}

describe('AI objective planning — Capture the Flag defense', () => {
  it('recovers its own dropped flag, where an idle objective-less AI leaves it lying in the field', () => {
    // Side A's flag starts dropped off to the side. With the ctf objectives the AI drives its
    // force onto the flag and the sim returns it home (a defender's touch resets it); the idle
    // control holds station and never approaches it — the baseline proving the recovery is the
    // defensive objective's work.
    const defense = buildCtfDefense({ flags: droppedOwnFlag(), withObjectives: true });
    const control = buildCtfDefense({ flags: droppedOwnFlag(), withObjectives: false });
    stepRig(defense, DEFENSE_BUDGET_TICKS);
    stepRig(control, DEFENSE_BUDGET_TICKS);

    // Recovered home: no carrier and the return timer back at rest (with no carrier, only a
    // home flag reads 0 — a dropped one is counting down).
    expect(ownFlag(defense.sim).carrier).toBeNull();
    expect(ownFlag(defense.sim).returnTimer).toBe(0);
    // Untouched: still lying in the field with its auto-return timer running.
    expect(ownFlag(control.sim).returnTimer).toBeGreaterThan(0);
  });

  it('chases the enemy carrier of its own flag and recovers it, where an idle AI lets the thief keep it', () => {
    // Side A's flag rests at FLAG_HOME; a lone side-B thief seeded on it grabs and holds it. With
    // the ctf objectives the AI converges on the carrier, kills it (its whole squad vs one dot),
    // and a defender returns the dropped flag home. The idle control's far-off squad never
    // engages, so the thief keeps the flag.
    const flags = (): CreateFlagParams[] => [
      { id: 'flag-A', home: FLAG_HOME, side: 'A', goalRegionId: 'base-A', radius: 3, returnTicks: DEFENSE_RETURN_TICKS },
    ];
    const defense = buildCtfDefense({ flags: flags(), withObjectives: true, thieves: [FLAG_HOME] });
    const control = buildCtfDefense({ flags: flags(), withObjectives: false, thieves: [FLAG_HOME] });
    stepRig(defense, DEFENSE_BUDGET_TICKS);
    stepRig(control, DEFENSE_BUDGET_TICKS);

    // Defended: the flag is home again — no enemy carrier and the timer at rest, so it was
    // reclaimed after the kill (not merely dropped and left lying).
    expect(ownFlag(defense.sim).carrier).toBeNull();
    expect(ownFlag(defense.sim).returnTimer).toBe(0);
    // Undefended: the thief still holds it.
    expect(ownFlag(control.sim).carrier).not.toBeNull();
  });

  it('finishes delivering an enemy flag it is already carrying rather than diverting to defend its own away flag', () => {
    // The carry rule: a side-A dot starts on the enemy flag (grabs it at once) while side A's own
    // flag is dropped away — a defensive pull that outranks fetching. The AI must still deliver the
    // carried flag to base-A for a capture (never abandon a near-score); had it diverted to recover
    // the own flag, the army would have marched away from base-A and scored nothing.
    const flags: CreateFlagParams[] = [
      { id: 'flag-A', home: { x: 30, y: 50 }, side: 'A', goalRegionId: 'base-A', radius: 3, returnTicks: DEFENSE_RETURN_TICKS, dropped: { x: 90, y: 20 } },
      { id: 'flag-B', home: { x: 50, y: 50 }, side: 'B', goalRegionId: 'base-A', radius: 3, returnTicks: DEFENSE_RETURN_TICKS },
    ];
    const baseA: Region = { kind: 'region', id: 'base-A', shape: 'circle', pos: { x: 20, y: 50 }, radius: 10 };
    // The squad sits on the enemy flag so it is carried from tick one; base-A is the deliver target.
    const rig = buildCtfDefense({ flags, withObjectives: true, regions: [baseA], squadHome: { x: 50, y: 50 } });
    stepRig(rig, DEFENSE_BUDGET_TICKS);

    // The carried enemy flag was delivered for a capture despite the own flag being away.
    expect(capturesOf(rig.sim, 'A')).toBeGreaterThanOrEqual(1);
  });

  it('plays capture-the-flag defense deterministically (two identical runs match tick-for-tick)', () => {
    const run = (): string => {
      const rig = buildCtfDefense({ flags: droppedOwnFlag(), withObjectives: true });
      stepRig(rig, DEFENSE_BUDGET_TICKS);
      const flag = ownFlag(rig.sim);
      // A live defensive scene — the AI actually recovered its flag — so this guards the
      // defensive planner's determinism, not a frozen or idle scene.
      expect(flag.carrier).toBeNull();
      expect(flag.returnTimer).toBe(0);
      return rig.sim.dots
        .filter((d) => d.side === 'A')
        .map((d) => `${d.id}:${String(d.pos.x)}:${String(d.pos.y)}:${String(d.hp)}`)
        .join('|');
    };

    expect(run()).toBe(run());
  });
});
