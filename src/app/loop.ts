/**
 * Fixed-timestep accumulator for the game loop (deliberately kept out of the
 * deterministic core, which exposes only a pure `step(dt)`). Given the real time
 * elapsed since the last frame, it decides how many constant `dt` steps to run
 * and how much time to bank for the next frame. A long stall is clamped to a
 * bounded number of sub-steps so the loop cannot enter the "spiral of death"
 * (each recovery step costing more wall-time than it represents). Pure and
 * side-effect free; the `requestAnimationFrame` driver that calls it lives in the
 * app's DOM boundary.
 */

export interface StepPlan {
  /** Number of fixed `dt` steps to run this frame. */
  steps: number;
  /** Real seconds left over, including any bounded whole-tick recovery debt. */
  accumulator: number;
}

/**
 * Plan the fixed steps for one rendered frame.
 *
 * The frame delta is clamped to `maxSteps * fixedDt` first, so a long stall can
 * never introduce unlimited wall-time debt. The planned work is also capped at
 * `maxSteps`, because the incoming accumulator may include unexecuted network
 * work. `completeSteps` bounds the bank after the driver reports actual execution.
 */
export function planSteps(
  accumulator: number,
  frameDelta: number,
  fixedDt: number,
  maxSteps: number,
): StepPlan {
  const clamped = Math.min(frameDelta, maxSteps * fixedDt);
  const total = accumulator + clamped;
  const steps = Math.min(maxSteps, Math.floor(total / fixedDt));
  return { steps, accumulator: total - steps * fixedDt };
}

/** Bank ticks blocked by the network, with a bounded recovery workload. */
export function completeSteps(plan: StepPlan, executed: number, fixedDt: number, maxSteps: number): number {
  return Math.min(maxSteps * fixedDt, plan.accumulator + (plan.steps - executed) * fixedDt);
}

/** Convert frame and input timestamps to match milliseconds, excluding time in a solo menu. */
export class MatchClock {
  private openedAt: number | null = null;
  private excluded = 0;

  constructor(private readonly pauseOnMenu: boolean) {}

  get paused(): boolean { return this.openedAt !== null; }

  setMenuOpen(open: boolean, wallMs: number): void {
    if (!this.pauseOnMenu || open === this.paused) return;
    if (this.openedAt !== null) this.excluded += wallMs - this.openedAt;
    this.openedAt = open ? wallMs : null;
  }

  at(wallMs: number): number {
    return (this.openedAt ?? wallMs) - this.excluded;
  }
}
