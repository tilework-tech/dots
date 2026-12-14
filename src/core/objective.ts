/**
 * The AI objective contract — the small, mode-agnostic vocabulary the AI plans over
 * instead of the old hardcoded linear lane (spec §1.6/§1.7). A mode turns the current
 * board into a priority-ordered list of {@link Objective}s; the AI picks a `take` to
 * press and a `hold` to garrison from that list.
 *
 * The read model ({@link ObjectiveBoard}) is a **core-level** projection of the board's
 * capture points, so a mode's `objectivesFor` depends only on core — never on the `ai`
 * layer's `BoardView` (which would make `modes → ai` a cycle). The AI builds an
 * `ObjectiveBoard` from its own view before calling the mode.
 *
 * All logic here is pure and deterministic (fixed iteration order, id tie-breaks, no
 * RNG, no wall clock), so a mode's objective list is lockstep-safe.
 */

import type { SideId } from './matchdef';

/**
 * What the AI should do with a target. `take`/`hold` (capture points) ship now; the
 * remaining verbs are reserved for the objective-carrying modes' AI (spec §1.7) and
 * have no producer yet.
 */
export type ObjectiveVerb = 'take' | 'hold' | 'deny' | 'escort' | 'return' | 'eliminate';

/**
 * Whether a verb targets a payload cart (a moving position) rather than a capture point —
 * the objectives the AI routes to its escort brain instead of the capture-point lane brain.
 */
export function isPayloadVerb(verb: ObjectiveVerb): boolean {
  return verb === 'escort' || verb === 'deny';
}

/**
 * Whether a verb targets a flag (capture-the-flag) rather than a capture point or a
 * payload — the objectives the AI routes to its flag brain. `return` (fetch the enemy
 * flag and deliver it home) ships now; the defensive flag verbs are a later follow-up.
 * Kept distinct from {@link isPayloadVerb} so `deny` (a payload contest) is never misrouted
 * to the flag brain and vice versa.
 */
export function isFlagVerb(verb: ObjectiveVerb): boolean {
  return verb === 'return';
}

/** One thing the AI should pursue: a verb, the entity it targets, and a relative urgency. */
export interface Objective {
  verb: ObjectiveVerb;
  /** The id of the entity (today: a capture point) this objective concerns. */
  targetId: string;
  /** Higher = more urgent; the AI resolves ties deterministically by ascending `targetId`. */
  priority: number;
  /**
   * A side goal (a satellite beside the hill): the AI's main body never plans over it; small
   * detachments go after it instead. Absent ⇒ a main objective.
   */
  secondary?: true;
}

/** A capture point as an objective is planned from: identity, ownership, and its rule gates. */
export interface ObjectivePoint {
  id: string;
  owner: SideId | null;
  capturableBy: SideId[] | 'all';
  requires: Record<SideId, string[]>;
  /** The side currently capturing it, or `null` — drives defend urgency. */
  capturingSide: SideId | null;
  captureProgress: number;
}

/** A payload (escort cart) as an objective is planned from: its id and the side escorting it. */
export interface ObjectivePayload {
  id: string;
  /** The escorting side — the only side whose lone, uncontested presence advances the cart. */
  side: SideId;
}

/** A flag (capture-the-flag) as an objective is planned from: its id, defender, and rest state. */
export interface ObjectiveFlag {
  id: string;
  /** The defending side — only an *enemy* of this side may carry the flag, so an enemy fetches it. */
  side: SideId;
  /** Whether the flag rests safely at its base; `false` means it is away (carried or dropped). */
  atHome: boolean;
}

/** The core-level board read a mode's {@link ObjectivesFor} plans over. `sides` is sorted ascending. */
export interface ObjectiveBoard {
  sides: readonly SideId[];
  points: readonly ObjectivePoint[];
  /** The escort carts on the map; absent when the mode has none. */
  payloads?: readonly ObjectivePayload[];
  /** The capture-the-flag flags on the map; absent when the mode has none. */
  flags?: readonly ObjectiveFlag[];
}

/** A mode's objective producer: the board → the side's priority-ordered objective list. */
export type ObjectivesFor = (side: SideId, board: ObjectiveBoard) => Objective[];

/** Base urgency of holding an owned point that is not under attack. */
const HOLD_BASE = 1;
/** Base urgency of taking an eligible unowned point. */
const TAKE_BASE = 10;
/** Urgency of defending an owned point an enemy is actively capturing — above any `take`. */
const HOLD_CONTESTED = 100;

/**
 * Whether `side` may capture the point at `index` right now — the same two gates the
 * sim's capture clock applies (mirrors `Simulation.isEligible` / `ownsAllPreceding`,
 * spec §1.4): `capturableBy` must admit the side, and its `requires` must be met
 * (self-reference ⇒ independent; explicit ids ⇒ own all of them; empty ⇒ own every
 * point between the target and the side's home end — the linear chain).
 */
function objectiveEligible(board: ObjectiveBoard, side: SideId, index: number): boolean {
  const point = board.points[index]!;
  if (point.capturableBy !== 'all' && !point.capturableBy.includes(side)) return false;
  const req = point.requires[side];
  if (req !== undefined && req.length > 0) {
    if (req.includes(point.id)) return true; // self-reference ⇒ independent
    for (const reqId of req) {
      const prereq = board.points.find((p) => p.id === reqId);
      if (prereq === undefined || prereq.owner !== side) return false;
    }
    return true;
  }
  return ownsAllPreceding(board, side, index);
}

/**
 * The empty-`requires` linear-chain default: `side` must own every point between the
 * target and its home end. The first (lowest, ascending) side advances from the
 * low-index end; every other side from the high-index end (reproducing A-ascends /
 * B-descends 5cp).
 */
function ownsAllPreceding(board: ObjectiveBoard, side: SideId, index: number): boolean {
  const points = board.points;
  if (side === board.sides[0]) {
    for (let j = 0; j < index; j++) if (points[j]!.owner !== side) return false;
  } else {
    for (let j = index + 1; j < points.length; j++) if (points[j]!.owner !== side) return false;
  }
  return true;
}

/**
 * The shared take/hold policy for the capture-point modes (linear-cp, koth, domination,
 * attack-defend): hold every point the side owns, take every eligible unowned point.
 * Priority buckets it so the AI defends first, then presses, then garrisons quietly —
 * a point an enemy is capturing outranks a fresh take, which outranks a safe hold; a
 * point the side is already capturing edges out a fresh one (commitment inertia). Pure
 * and deterministic; the AI breaks equal priorities by `targetId`.
 */
export function capturePointObjectives(side: SideId, board: ObjectiveBoard): Objective[] {
  const objectives: Objective[] = [];
  board.points.forEach((point, index) => {
    if (point.owner === side) {
      const contested = point.capturingSide !== null && point.capturingSide !== side;
      const priority = contested ? HOLD_CONTESTED + point.captureProgress : HOLD_BASE;
      objectives.push({ verb: 'hold', targetId: point.id, priority });
    } else if (objectiveEligible(board, side, index)) {
      const advancing = point.capturingSide === side ? point.captureProgress : 0;
      objectives.push({ verb: 'take', targetId: point.id, priority: TAKE_BASE + advancing });
    }
  });
  return objectives;
}

/** Base urgency of an escort/deny objective on a cart. */
const PAYLOAD_BASE = 10;

/**
 * The escort/deny policy for the payload modes (escort): the side escorting a cart is
 * told to `escort` it (drive the army onto it to advance it by presence); every other
 * side is told to `deny` it (drive the army onto it to contest/freeze it). Both verbs
 * name the cart's id; the AI resolves the cart's live position from its own view. Pure
 * and deterministic (payloads iterated in entity order; no RNG, no wall clock).
 */
export function payloadObjectives(side: SideId, board: ObjectiveBoard): Objective[] {
  const objectives: Objective[] = [];
  for (const cart of board.payloads ?? []) {
    const verb: ObjectiveVerb = cart.side === side ? 'escort' : 'deny';
    objectives.push({ verb, targetId: cart.id, priority: PAYLOAD_BASE });
  }
  return objectives;
}

/** Base urgency of fetching an enemy flag. */
const FLAG_BASE = 10;
/** Urgency of recovering the side's own flag once it is away from home — above any fetch. */
const FLAG_DEFEND = 100;

/**
 * The capture-the-flag policy, offense with reactive defense. Every `return` objective names
 * a flag the AI's flag brain converges on:
 * - an *enemy* flag is fetched and carried home to its goal region (the offensive loop);
 * - the side's *own* flag, once it is away from home (an enemy is carrying it or it lies
 *   dropped), is recovered — converging on it chases the carrier (the sim's combat forces a
 *   drop) or reclaims a dropped flag (a defender's touch returns it home). Recovering the own
 *   flag outranks fetching (`FLAG_DEFEND` > `FLAG_BASE`), so a threatened side defends first;
 *   an own flag safe at home yields no objective. The brain's carry rule keeps a mid-carry
 *   attacker from abandoning a near-score to defend. Pure and deterministic (flags iterated in
 *   entity order; no RNG, no wall clock).
 */
export function ctfObjectives(side: SideId, board: ObjectiveBoard): Objective[] {
  const objectives: Objective[] = [];
  for (const flag of board.flags ?? []) {
    if (flag.side === side) {
      if (!flag.atHome) objectives.push({ verb: 'return', targetId: flag.id, priority: FLAG_DEFEND });
    } else {
      objectives.push({ verb: 'return', targetId: flag.id, priority: FLAG_BASE });
    }
  }
  return objectives;
}
