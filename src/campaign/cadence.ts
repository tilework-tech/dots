import type { Effect, Trigger } from '../core';

/** Fixed-tick, one-shot beats; each callback authors all simultaneous pressure at that beat. */
export function everySeconds(
  start: number,
  period: number,
  count: number,
  effectsFn: (index: number) => Effect[],
): Trigger[] {
  if (
    !Number.isFinite(start) || start < 0 ||
    !Number.isFinite(period) || Math.round(period * 60) < 1 ||
    !Number.isInteger(count) || count < 0
  ) throw new Error('Cadence needs a nonnegative start, positive period and whole count');
  const startTicks = Math.round(start * 60);
  const periodTicks = Math.round(period * 60);
  return Array.from({ length: count }, (_, i) => ({
    id: `cadence-${startTicks}-${periodTicks}-${String(i).padStart(3, '0')}`,
    when: 'everyTick',
    conditions: [{ kind: 'timerElapsed', ticks: startTicks + i * periodTicks }],
    effects: effectsFn(i),
    once: true,
    enabled: true,
  }));
}
