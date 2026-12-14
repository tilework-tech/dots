/**
 * Layout of the nearest-first hold meter: a bar with ticks at 2 / 6 / 12 / 18 / 24 / all, evenly
 * spaced, that fills as the hold takes more men. Pure layout (fractions of the bar's width); the
 * app draws it in pencil.
 */

import { NEAREST_TICKS } from './nearest-grab';

export interface MeterInput {
  /** Men the hold takes now. */
  count: number;
  /** Men the hold can take ("all"). */
  total: number;
}

export interface MeterTick {
  value: number;
  label: string;
  /** Where the tick stands, 0..1 along the bar. */
  at: number;
  /** False for a number the army is too small to reach (drawn grey). */
  reachable: boolean;
  /** Whether the fill has reached it. */
  reached: boolean;
  /** Whether the count is exactly on it now. */
  current: boolean;
}

export function meterLayout({ count, total }: MeterInput): { fill: number; ticks: MeterTick[] } {
  const slots = NEAREST_TICKS.length + 1;
  const ticks: MeterTick[] = [...NEAREST_TICKS, total].map((value, i) => {
    const all = i === NEAREST_TICKS.length;
    const reachable = all || value < total;
    const reached = reachable && count >= value && total > 0;
    return { value, label: all ? 'all' : String(value), at: (i + 1) / slots, reachable, reached, current: reachable && count === value && total > 0 };
  });
  // The fill runs linearly between the ticks the army can reach (and the bar's start).
  const marks = [{ value: 0, at: 0 }, ...ticks.filter((t) => t.reachable)];
  let fill = 0;
  for (let i = 1; i < marks.length; i++) {
    const a = marks[i - 1]!, b = marks[i]!;
    if (count >= b.value) { fill = b.at; continue; }
    fill = a.at + ((b.at - a.at) * (count - a.value)) / Math.max(1, b.value - a.value);
    break;
  }
  return { fill: total > 0 ? Math.min(1, fill) : 0, ticks };
}
