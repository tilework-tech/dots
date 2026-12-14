import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { CampaignSpeedController } from './campaign-speed';
import { completeSteps, planSteps } from './loop';

const DT = 1 / 60;
const MAX_STEPS = 15;

/** Drive the production accumulator and a real simulation at the selected rate. */
function runFrames(speed: CampaignSpeedController, frames: number): Simulation {
  const sim = new Simulation({ maxSpeed: 5 });
  sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 20, y: 20 }, target: { x: 100, y: 20 } }));
  let accumulator = 0;
  for (let frame = 0; frame < frames; frame++) {
    const plan = planSteps(accumulator, speed.frameDelta(DT), DT, MAX_STEPS);
    for (let tick = 0; tick < plan.steps; tick++) sim.step(DT);
    accumulator = completeSteps(plan, plan.steps, DT, MAX_STEPS);
  }
  return sim;
}

describe('campaign game speed', () => {
  it('starts each mission at normal speed and alternates between 1x and 2x', () => {
    const speed = new CampaignSpeedController();
    speed.start({ modeId: 'mission', online: false });
    expect(speed.enabled).toBe(true);
    expect(speed.speed).toBe(1);
    expect(speed.frameDelta(0.02)).toBe(0.02);
    speed.toggle();
    expect(speed.speed).toBe(2);
    expect(speed.frameDelta(0.02)).toBe(0.04);
    speed.toggle();
    expect(speed.speed).toBe(1);
    speed.toggle();
    speed.start({ modeId: 'mission', online: false });
    expect(speed.speed).toBe(1);
  });

  it('reaches the identical simulation state in half the rendered frames at 2x', () => {
    const normal = new CampaignSpeedController();
    normal.start({ modeId: 'mission', online: false });
    const fast = new CampaignSpeedController();
    fast.start({ modeId: 'mission', online: false });
    fast.toggle();

    const normalSim = runFrames(normal, 240);
    const fastSim = runFrames(fast, 120);

    expect(normalSim.dots[0]!.pos.x).toBeGreaterThan(20);
    expect(fastSim.dots).toEqual(normalSim.dots);
    expect(fastSim.getMatchResult()).toEqual(normalSim.getMatchResult());
  });

  it('banks partial ticks across speed changes without speeding up already banked time', () => {
    const speed = new CampaignSpeedController();
    speed.start({ modeId: 'mission', online: false });
    let plan = planSteps(0, speed.frameDelta(DT / 2), DT, MAX_STEPS);
    expect(plan.steps).toBe(0);
    let bank = completeSteps(plan, 0, DT, MAX_STEPS);
    speed.toggle();
    plan = planSteps(bank, speed.frameDelta(DT / 8), DT, MAX_STEPS);
    expect(plan.steps).toBe(0);
    bank = completeSteps(plan, 0, DT, MAX_STEPS);
    speed.toggle();
    plan = planSteps(bank, speed.frameDelta(DT / 4), DT, MAX_STEPS);
    expect(plan.steps).toBe(1);
    expect(completeSteps(plan, 1, DT, MAX_STEPS)).toBeCloseTo(0, 12);
  });

  it.each([
    { modeId: 'mission', online: true },
    { modeId: 'linear-cp', online: false },
    { modeId: 'linear-cp', online: true },
    { modeId: 'escort', online: false },
  ])('leaves the existing clock untouched for $modeId online=$online', (match) => {
    const speed = new CampaignSpeedController();
    speed.start(match);
    speed.toggle();
    expect(speed.enabled).toBe(false);
    expect(speed.speed).toBe(1);
    expect(speed.frameDelta(0.023)).toBe(0.023);
  });

  it('disables the control on result or quit until another mission starts', () => {
    const speed = new CampaignSpeedController();
    expect(speed.enabled).toBe(false);
    speed.start({ modeId: 'mission', online: false });
    speed.toggle();
    speed.finish();
    speed.toggle();
    expect(speed.enabled).toBe(false);
    expect(speed.frameDelta(0.02)).toBe(0.02);
    speed.start({ modeId: 'mission', online: false });
    expect(speed.enabled).toBe(true);
    expect(speed.speed).toBe(1);
  });

  it('resets a fast campaign before entering an online match', () => {
    const speed = new CampaignSpeedController();
    speed.start({ modeId: 'mission', online: false });
    speed.toggle();
    expect(speed.speed).toBe(2);
    speed.start({ modeId: 'mission', online: true });
    expect(speed.enabled).toBe(false);
    expect(speed.speed).toBe(1);
    expect(speed.frameDelta(0.02)).toBe(0.02);
  });
});
