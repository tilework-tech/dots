/**
 * The one-time hint that teaches how to select a smaller group. It is
 * due the first time a match starts the player with two or more groups they can order
 * (companies; civilians left out), or opens a mission whose
 * orders split one block into groups, and never again once shown.
 */

import type { Dot } from '../core/dot';
import type { ParticipantId } from '../core/matchdef';
import { companyOf } from '../input/hit-unit';
import { grabbable } from '../input/order';

export const SPLIT_HINT_TEXT = 'Drag right away to move a few troops. Hold longer to select more.';
/** `localStorage` flag set once the hint has been shown. */
export const SPLIT_HINT_KEY = 'dots.hint.split.seen';
/** Seconds the hint stays up. */
export const SPLIT_HINT_SECONDS = 8;

/** Missions (by map presentation id) whose characters teach splitting in their own dialogue. */
const TAUGHT_IN_DIALOGUE: ReadonlySet<string> = new Set(['hunt']);

/** Missions (by map presentation id) whose orders ask for two or more groups from one block. */
const GROUP_MISSIONS: ReadonlySet<string> = new Set(['saltfen', 'corran', 'castle', 'hillfort', 'ravensburg']);

/** Whether to show the hint now: the player starts with, or is asked for, two or more groups and has not seen it. */
export function splitHintDue(dots: readonly Dot[], owner: ParticipantId, seen: boolean, mission?: string): boolean {
  if (seen) return false;
  if (mission !== undefined && TAUGHT_IN_DIALOGUE.has(mission)) return false;
  if (mission !== undefined && GROUP_MISSIONS.has(mission)) return true;
  const soldiers = dots.filter((dot) => grabbable(dot, owner) && dot.role !== 'civilian');
  const counted = new Set<number>();
  let groups = 0;
  for (const dot of soldiers) {
    if (counted.has(dot.id)) continue;
    groups++;
    for (const id of companyOf(soldiers, owner, [dot.id])!.ids) counted.add(id);
  }
  return groups >= 2;
}
