import { describe, expect, it } from 'vitest';

import { createDot, createFlag, DEFAULT_TUNING, Simulation } from '../core/index';
import type { CreateFlagParams, MapData, Region, Side, Tuning } from '../core/index';
import { ctfMode, CTF_CAPTURE_TARGET } from './ctf';
import { overtimeDeadlineTicks } from './mode';

/**
 * Behavior tests for the capture-the-flag mode. A side wins by carrying the enemy
 * flag into its own base region `CTF_CAPTURE_TARGET` times. Tests drive the public
 * `Simulation` boundary and assert the observed winner / reason and capture counts;
 * the mode's ruleset is a black box. A wide flag radius keeps a stationary dot on
 * the flag, and the carrier is teleported between the flag's home and the goal so
 * the scoring loop is deterministic and fast (no pathing under test here).
 */

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6' },
  { id: 'B', color: '#ef4444' },
];

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function tuning(): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0 };
}

/** A tuning with a short round timer (~30 ticks) so the overtime buzzer is reachable under test. */
function shortTuning(): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit: 0.5 };
}

const HOME_A = { x: 100, y: 0 };
const GOAL_A_CENTER = { x: 0, y: 0 };
const A_GOAL: Region = { kind: 'region', id: 'base-A', shape: 'circle', pos: GOAL_A_CENTER, radius: 5 };

/** Side A's flag: defended by A, delivered by an enemy to `base-A`. */
const FLAG_A: CreateFlagParams = {
  id: 'flag-A',
  home: HOME_A,
  side: 'A',
  goalRegionId: 'base-A',
  radius: 50,
};

/** A minimal CTF map carrying side A's flag and its base region. */
function ctfMap(): MapData {
  return {
    version: 1,
    bounds: { width: 200, height: 100 },
    symmetry: 'none',
    entities: [createFlag(FLAG_A), A_GOAL],
  };
}

/** Drive one full capture: teleport the carrier to the flag, grab, deliver to the goal, score. */
function scoreOnce(sim: Simulation, carrier: { pos: { x: number; y: number } }): void {
  carrier.pos = { ...HOME_A };
  step(sim, 1); // grab the resting flag
  carrier.pos = { ...GOAL_A_CENTER };
  step(sim, 1); // deliver to the base region — scores and resets the flag home
}

/** Start (and hold) a live carry: the enemy grabs the resting flag at its home, short of the goal. */
function grabFlag(sim: Simulation, carrier: { pos: { x: number; y: number } }): void {
  carrier.pos = { ...HOME_A };
  step(sim, 1); // an enemy on the flag's home grabs it; it now rides the carrier, un-scored
}

describe('ctf mode', () => {
  it('declares a side the winner once it reaches the capture target', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      flags: [FLAG_A],
      regions: [A_GOAL],
      ruleset: ctfMode.buildRuleset(SIDES, ctfMap(), tuning()),
    });
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    for (let i = 0; i < CTF_CAPTURE_TARGET; i++) scoreOnce(sim, carrier);

    expect(sim.getMatchStatus().flagCaptures.find((f) => f.side === 'B')?.captures).toBe(
      CTF_CAPTURE_TARGET,
    );
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'win-B' });
  });

  it('does not declare a winner before the capture target is reached', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      flags: [FLAG_A],
      regions: [A_GOAL],
      ruleset: ctfMode.buildRuleset(SIDES, ctfMap(), tuning()),
    });
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    scoreOnce(sim, carrier); // one capture, short of the target

    expect(sim.getMatchStatus().flagCaptures.find((f) => f.side === 'B')?.captures).toBe(1); // a real capture happened
    expect(sim.getMatchResult()).toBeNull(); // ...but the match is not over
  });

  it('resolves the round buzzer to the side with the most flag captures short of the target', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      flags: [FLAG_A],
      regions: [A_GOAL],
      ruleset: ctfMode.buildRuleset(SIDES, ctfMap(), shortTuning()),
      endResolver: ctfMode.hooks?.resolveEnd,
    });
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    scoreOnce(sim, carrier); // B leads 1–0, well short of the 3-capture target
    step(sim, 60); // run past the round buzzer

    expect(sim.getMatchStatus().flagCaptures.find((f) => f.side === 'B')?.captures).toBe(1);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'buzzer' });
  });
});

/**
 * Don't-end-mid-carry overtime grace: the anti-stalemate round buzzer is suspended
 * while a flag is actively carried (a carrier in transit toward a base could still
 * tie or decide the match), and fires only once no flag is being carried. The CTF
 * counterpart of the escort overtime grace. Tested at the public `Simulation`
 * boundary via the observed match result; the mode's ruleset stays a black box.
 */
describe('ctf don\'t-end-mid-carry overtime grace', () => {
  function overtimeSim(): Simulation {
    return new Simulation({
      sides: ['A', 'B'],
      flags: [FLAG_A],
      regions: [A_GOAL],
      ruleset: ctfMode.buildRuleset(SIDES, ctfMap(), shortTuning()),
      endResolver: ctfMode.hooks?.resolveEnd,
    });
  }

  it('suspends the round buzzer while a flag is actively carried', () => {
    const sim = overtimeSim();
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    grabFlag(sim, carrier); // a live carry, short of the goal — B has not scored
    step(sim, 60); // run well past the round buzzer while the flag is mid-carry

    expect(sim.getMatchStatus().flagCaptures.find((f) => f.side === 'B')?.captures).toBe(0); // truly un-scored
    expect(sim.getMatchResult()).toBeNull(); // the match does not end mid-carry
    expect(sim.getMatchStatus().overtime).toBe(true); // clock at 0, match live ⇒ overtime
  });

  it('resolves the buzzer once the carry ends and the flag drops', () => {
    const sim = overtimeSim();
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    scoreOnce(sim, carrier); // B leads 1–0, the flag returns home
    grabFlag(sim, carrier); // B starts a fresh live carry
    step(sim, 60); // past the buzzer, still mid-carry
    expect(sim.getMatchResult()).toBeNull(); // still suspended

    carrier.hp = 0; // the carrier is downed mid-carry; the flag drops (no carrier)
    step(sim, 1);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'buzzer' }); // now it fires — most captures wins
  });

  it('still lets the attacker win outright by reaching the target during overtime', () => {
    const sim = overtimeSim();
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    for (let i = 0; i < CTF_CAPTURE_TARGET - 1; i++) scoreOnce(sim, carrier); // one short of the target
    grabFlag(sim, carrier); // a live carry holds overtime open past the buzzer
    step(sim, 60);
    expect(sim.getMatchResult()).toBeNull(); // suspended, not yet decided

    carrier.pos = { ...GOAL_A_CENTER };
    step(sim, 1); // deliver the decisive capture in overtime

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'win-B' });
  });

  it('ends an indefinite live carry at the hard cap, awarding the most-captures leader', () => {
    const sim = overtimeSim();
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    scoreOnce(sim, carrier); // B leads 1–0, short of the target
    grabFlag(sim, carrier); // a live carry the carrier holds forever — the grace never releases the buzzer
    expect(sim.getMatchStatus().flagCaptures.find((f) => f.side === 'B')?.captures).toBe(1); // B genuinely leads

    const cap = overtimeDeadlineTicks(shortTuning());
    step(sim, cap - 10); // deep into overtime, still short of the cap (a few setup ticks already elapsed)
    expect(sim.getMatchResult()).toBeNull(); // the grace still suspends the buzzer mid-carry

    step(sim, 20); // cross the cap
    // The cap fires the buzzer despite the flag still being carried; resolveEnd
    // upgrades the endMatch to the most-captures leader (B, 1–0).
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'buzzer' });
  });
});

/**
 * The one win rule the closed ruleset vocabulary cannot express (spec §1.6): the
 * most-flag-captures overtime tiebreak. It lives in the mode's coded end-resolver
 * hook, which upgrades the round-timer draw into the side with more captures (an
 * exact tie stays a draw). Tested at the mode's public boundary as a pure function
 * of the end-of-match reads.
 */
describe('ctf buzzer overtime hook', () => {
  const resolveEnd = ctfMode.hooks?.resolveEnd;
  const reads = (a: number, b: number) => ({
    capturePoints: [],
    flagCaptures: [
      { side: 'A', captures: a },
      { side: 'B', captures: b },
    ],
  });

  it('awards a buzzer draw to the side with the most flag captures', () => {
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(2, 1))).toEqual({
      winner: 'A',
      reason: 'buzzer',
    });
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(1, 3))).toEqual({
      winner: 'B',
      reason: 'buzzer',
    });
  });

  it('leaves an equal capture count a draw at the buzzer', () => {
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(1, 1))).toEqual({
      winner: null,
      reason: 'buzzer',
    });
    expect(resolveEnd!({ winner: null, reason: 'buzzer' }, reads(0, 0))).toEqual({
      winner: null,
      reason: 'buzzer',
    });
  });

  it('passes a decisive (capture-target) win through untouched, ignoring the capture tally', () => {
    // B is the decided winner even though A leads on captures — a decisive outcome
    // must pass through, never be recomputed from the tally.
    expect(resolveEnd!({ winner: 'B', reason: 'win-B' }, reads(3, 0))).toEqual({
      winner: 'B',
      reason: 'win-B',
    });
  });
});
