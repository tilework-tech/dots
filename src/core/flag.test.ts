import { describe, expect, it } from 'vitest';

import { createDot, Simulation } from './index';
import type { CreateFlagParams, Region, Ruleset } from './index';

/**
 * Behavior tests for the flag (capture-the-flag) sim subsystem: a capturable flag
 * that attaches to a contacting enemy dot, rides its carrier, drops on carrier
 * death, returns home on a defender touch or an unattended timer, and scores a
 * capture when carried into its goal region. Tests drive the public `Simulation`
 * boundary — the flag's runtime `carrier`/`pos` (read the same way the capture
 * tests read a point's `owner`) and the capture counts on `getMatchStatus()` — and
 * treat the interior as a black box. A large flag `radius` over short distances
 * keeps a stationary dot "on the flag" for the whole test, so presence — not
 * pathing — is what is under test. Each test carries a positive control so it
 * genuinely fails until the subsystem exists.
 */

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/** A base region an enemy carrier delivers side A's flag to, centered at the origin. */
const A_GOAL: Region = { kind: 'region', id: 'base-A', shape: 'circle', pos: { x: 0, y: 0 }, radius: 5 };

/** Side A's flag, defended by A, scored by an enemy who reaches `base-A`. Wide contact radius. */
function aFlag(overrides: Partial<CreateFlagParams> = {}): CreateFlagParams {
  return {
    id: 'flag-A',
    home: { x: 100, y: 0 },
    side: 'A',
    goalRegionId: 'base-A',
    radius: 50,
    returnTicks: 30,
    ...overrides,
  };
}

/** How many flags a side has captured, per the HUD snapshot. */
function capturesOf(sim: Simulation, side: string): number {
  const entry = sim.getMatchStatus().flagCaptures.find((f) => f.side === side);
  return entry ? entry.captures : 0;
}

describe('flag subsystem — pickup', () => {
  it('attaches a resting flag to a lone enemy dot', () => {
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [A_GOAL] });
    sim.addDot(createDot({ id: 7, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    step(sim, 1);

    expect(sim.flags[0]!.carrier).toBe(7);
  });

  it('never attaches a flag to a dot of its own side', () => {
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [A_GOAL] });
    sim.addDot(createDot({ id: 7, side: 'A', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    step(sim, 1);

    expect(sim.flags[0]!.carrier).toBeNull();
  });

  it('breaks a simultaneous pickup tie toward the lowest dot id', () => {
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [A_GOAL] });
    sim.addDot(createDot({ id: 5, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    step(sim, 1);

    expect(sim.flags[0]!.carrier).toBe(3);
  });
});

describe('flag subsystem — scoring', () => {
  it('scores a capture for the carrier’s side when the flag reaches its goal region, then resets home', () => {
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [A_GOAL] });
    // A B-dot grabs A's flag at (100,0) and walks it to the goal region at the origin.
    const carrier = sim.addDot(
      createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }),
    );
    step(sim, 1);
    expect(sim.flags[0]!.carrier).toBe(1); // control: it is actually being carried

    carrier.pos = { x: 0, y: 0 }; // deliver to the base region
    step(sim, 1);

    expect(capturesOf(sim, 'B')).toBe(1);
    expect(sim.flags[0]!.carrier).toBeNull();
    expect(sim.flags[0]!.pos).toEqual({ x: 100, y: 0 }); // reset to home
  });
});

describe('flag subsystem — drop and return', () => {
  it('drops the flag at the carrier’s position when the carrier dies', () => {
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [A_GOAL] });
    // A B-dot grabs the flag at home, carries it to a clear spot (50,0), then dies.
    const carrier = sim.addDot(
      createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }),
    );
    step(sim, 1);
    expect(sim.flags[0]!.carrier).toBe(1); // control: carried before death

    carrier.pos = { x: 50, y: 0 };
    carrier.hp = 0; // the carrier is killed with no other dots nearby
    step(sim, 1);

    expect(sim.flags[0]!.carrier).toBeNull(); // dropped, not carried onward
    expect(sim.flags[0]!.pos.x).toBeCloseTo(50, 1); // dropped at the death position...
    expect(sim.flags[0]!.pos.y).toBeCloseTo(0, 1); // ...not returned home (100,0)
  });

  it('returns a dropped flag home when a defender touches it', () => {
    // Seed the flag already dropped at the origin, then let an A defender reclaim it.
    const sim = new Simulation({
      sides: ['A', 'B'],
      flags: [aFlag({ home: { x: 100, y: 0 }, dropped: { x: 0, y: 0 } })],
      regions: [A_GOAL],
    });
    expect(sim.flags[0]!.pos).toEqual({ x: 0, y: 0 }); // control: it starts dropped, not home

    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    step(sim, 1);

    expect(sim.flags[0]!.carrier).toBeNull();
    expect(sim.flags[0]!.pos).toEqual({ x: 100, y: 0 }); // reclaimed home by the defender
  });

  it('auto-returns a dropped flag home once its unattended timer expires', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      flags: [aFlag({ home: { x: 100, y: 0 }, dropped: { x: 0, y: 0 }, returnTicks: 10 })],
      regions: [A_GOAL],
    });
    // No dot touches it: it should sit dropped until the timer runs out.

    step(sim, 9);
    expect(sim.flags[0]!.pos).toEqual({ x: 0, y: 0 }); // still dropped just before expiry

    step(sim, 1);
    expect(sim.flags[0]!.pos).toEqual({ x: 100, y: 0 }); // auto-returned home at expiry
  });
});

describe('flag subsystem — ruleset hooks are live', () => {
  it('the resetFlag effect returns a carried flag home', () => {
    // A ruleset that resets the flag one tick in; proves the effect is wired, not inert.
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'reset-it',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 2 }],
          effects: [{ kind: 'resetFlag', flagId: 'flag-A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    // A small contact radius so the carrier, once walked off home, cannot re-grab it.
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag({ radius: 2 })], regions: [A_GOAL], ruleset });
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    step(sim, 1);
    expect(sim.flags[0]!.carrier).toBe(1); // control: carried before the reset fires

    carrier.pos = { x: 50, y: 0 }; // carry it clear of home and the goal region
    step(sim, 2);

    expect(sim.flags[0]!.carrier).toBeNull();
    expect(sim.flags[0]!.pos).toEqual({ x: 100, y: 0 });
  });

  it('the entityInRegion condition reads the flag’s live position', () => {
    // Win when the flag sits inside a plain zone (distinct from its scoring goal, so
    // the subsystem does not reset it out from under the condition). Home (100,0) is
    // outside the zone.
    const zone: Region = { kind: 'region', id: 'zone-X', shape: 'circle', pos: { x: 0, y: 0 }, radius: 5 };
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'win-B',
          when: 'everyTick',
          conditions: [{ kind: 'entityInRegion', entityId: 'flag-A', regionId: 'zone-X' }],
          effects: [{ kind: 'declareVictory', side: 'B' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({ sides: ['A', 'B'], flags: [aFlag()], regions: [zone], ruleset });
    const carrier = sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 100, y: 0 }, maxHp: 1000 }));

    step(sim, 2);
    expect(sim.getMatchResult()).toBeNull(); // control: not yet in the region

    carrier.pos = { x: 0, y: 0 };
    step(sim, 1);
    expect(sim.getMatchResult()?.winner).toBe('B');
  });
});
