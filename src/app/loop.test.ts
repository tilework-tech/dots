import { describe, expect, it } from 'vitest';
import { planSteps, completeSteps, MatchClock } from './loop';

const DT = 1 / 60;

describe('planSteps fixed-timestep accumulator', () => {
  it('runs one step per whole fixed-dt chunk in the frame delta', () => {
    const plan = planSteps(0, 3 * DT, DT, 5);

    expect(plan.steps).toBe(3);
    expect(plan.accumulator).toBeCloseTo(0, 10);
  });

  it('carries the sub-step remainder forward after the whole chunks', () => {
    const plan = planSteps(0, 2.5 * DT, DT, 5);

    expect(plan.steps).toBe(2);
    expect(plan.accumulator).toBeCloseTo(0.5 * DT, 10);
  });

  it('runs no steps for a frame shorter than one fixed-dt, banking the time', () => {
    const plan = planSteps(0, 0.4 * DT, DT, 5);

    expect(plan.steps).toBe(0);
    expect(plan.accumulator).toBeCloseTo(0.4 * DT, 10);
  });

  it('accumulates several short frames until a whole step is due', () => {
    const first = planSteps(0, 0.6 * DT, DT, 5);
    expect(first.steps).toBe(0);

    const second = planSteps(first.accumulator, 0.6 * DT, DT, 5);

    expect(second.steps).toBe(1);
    expect(second.accumulator).toBeCloseTo(0.2 * DT, 10);
  });

  it('clamps a huge stall to at most maxSteps (spiral-of-death guard), discarding excess time', () => {
    const plan = planSteps(0, 100 * DT, DT, 5);

    expect(plan.steps).toBe(5);
    expect(plan.accumulator).toBeCloseTo(0, 10);
  });

  it('never exceeds maxSteps even with a banked remainder, leaving less than one dt behind', () => {
    const plan = planSteps(0.5 * DT, 100 * DT, DT, 5);

    expect(plan.steps).toBe(5);
    expect(plan.accumulator).toBeLessThan(DT);
    expect(plan.accumulator).toBeCloseTo(0.5 * DT, 10);
  });
});

describe('network stalls in the fixed-step loop', () => {
  it('recovers unexecuted ticks when inputs arrive, keeping the fixed timestep', () => {
    let debt = 0, elapsed = 0;
    for (let frame = 0; frame < 60; frame++) {
      const plan = planSteps(debt, DT, DT, 5);
      const ran = frame < 3 ? 0 : plan.steps;
      elapsed += ran * DT;
      debt = completeSteps(plan, ran, DT, 5);
    }
    expect(elapsed).toBeCloseTo(1, 8);
    expect(debt).toBeCloseTo(0, 8);
  });

  it('bounds both catch-up work and retained debt after a prolonged network outage', () => {
    let debt = 0;
    for (let frame = 0; frame < 600; frame++) {
      const plan = planSteps(debt, DT, DT, 5);
      expect(plan.steps).toBeLessThanOrEqual(5);
      debt = completeSteps(plan, 0, DT, 5);
      expect(debt).toBeLessThanOrEqual(5 * DT);
    }
    const resumed = planSteps(debt, DT, DT, 5);
    expect(resumed.steps).toBe(5);
  });
});


it('retains partial execution and fractional frame time through a stalled frame', () => {
  const plan = planSteps(0, 2.5 * DT, DT, 5);
  const debt = completeSteps(plan, 1, DT, 5);
  const resumed = planSteps(debt, 0.5 * DT, DT, 5);
  expect(resumed.steps).toBe(2);
  expect(resumed.accumulator).toBeCloseTo(0, 8);
});

describe('match menu time', () => {
  it('excludes repeated solo pauses even if no frame runs until after Resume', () => {
    const clock = new MatchClock(true);
    clock.setMenuOpen(true, 100);
    expect(clock.at(900)).toBe(100);
    clock.setMenuOpen(false, 1100);
    expect(clock.at(1120)).toBe(120);
    clock.setMenuOpen(true, 1200);
    clock.setMenuOpen(false, 6200);
    expect(clock.at(6210)).toBe(210);
  });

  it('keeps online time running through the menu', () => {
    const clock = new MatchClock(false);
    clock.setMenuOpen(true, 100);
    expect(clock.at(900)).toBe(900);
    clock.setMenuOpen(false, 1100);
    expect(clock.at(1120)).toBe(1120);
  });
});
