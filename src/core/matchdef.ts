/**
 * `MatchDefinition` — the single serializable spine of a match.
 *
 * Every launch route (solo, online, replay) builds its deterministic simulation
 * from one `MatchDefinition`: it is the payload the room handshake sends, the log
 * header stores, and every peer rebuilds from. A match is `seed + sides +
 * participants + tuning`, tagged with a format `version` and the `modeId` that
 * produced it. Plain serializable data — no functions, no class instances — so it
 * clones cleanly across the transport and serializes into a log.
 *
 * This is the inward-most contract (core owns it); `net`, `server`, `app`,
 * `replay` all import from here. Deep-clone with {@link cloneMatchDefinition}
 * before handing a definition across a boundary a caller may mutate afterward.
 *
 * A definition may carry an explicit `map` (a `MapData`, minted by the setup
 * builder from the mode's generated or authored map). When it does, the match is
 * built from that map; when it is absent, the map derives from `seed` at build
 * time (see `createMatchSimulation`), exactly as the default 1v1 game plays today.
 */

import { cloneMapData } from './map';
import type { MapData } from './map';
import { cloneRuleset } from './ruleset';
import type { Ruleset } from './ruleset';
import { cloneVillageRules } from './villages';
import type { VillageRules } from './villages';

/** A side is an alliance: it owns objectives, has a color, and wins as a unit. */
export type SideId = string;

/**
 * The reserved alliance for unrescued neutral units (e.g. civilians awaiting
 * recruitment). It is deliberately kept out of every match's `sides` roster, so it
 * carries no reinforcement pool, no spawn anchor, and no victory weight, and its id
 * sits outside the `A`–`F` render palette so it draws in the neutral grey. A neutral
 * unit leaves this side only when a rostered-side dot recruits it by contact.
 */
export const NEUTRAL_SIDE: SideId = 'neutral';
/** A participant is one controller (human or AI) assigned to exactly one side. */
export type ParticipantId = string;

/** The tier an AI participant plays at (mirrors the AI difficulty vocabulary). */
export type AiTier = 'easy' | 'medium' | 'hard';

/** An alliance in the match: an id, a render color, and an optional attack/defend role. */
export interface Side {
  id: SideId;
  color: string;
  role?: 'attacker' | 'defender';
}

/** A controller assigned to a side — a human peer or an AI at a given tier. */
export interface Participant {
  id: ParticipantId;
  side: SideId;
  kind: 'human' | 'ai';
  /** The tier to play at when `kind === 'ai'`. */
  aiTier?: AiTier;
}

/**
 * The sim knobs that vary between matches: the `Simulation` tunables plus the
 * army-seeding recipe (`armySize`, `startSpacing`) both peers need to build
 * bit-identical simulations. Global to the match, except where `sideForces`
 * overrides a side's army size or reinforcement pool (asymmetric forces).
 */
export interface Tuning {
  /** Maximum movement speed in world units per second; absent retains the historical 10. */
  maxSpeed?: number;
  /** Wounded units' share of normal movement speed; absent retains 0.5. */
  woundedPace?: number;
  /** Contact damage per second; absent retains 2. */
  attackDamagePerSecond?: number;
  /** Health recovered per second out of combat; absent retains 0.5. */
  regenPerSecond?: number;
  /** Seconds without a nearby foe before recovery begins; absent retains 4. */
  regenDelay?: number;
  /** Reach of a seeded human army's watch before its first order; absent retains 24. */
  waitingArmyWatch?: number;
  /** Give idle authored human soldiers the same opening watch; their first order ends it. */
  authoredWaitingWatch?: true;
  /** Whole-army orders match slow escorts only when aimed at their civilian or payload ring. */
  targetedEscortPace?: true;
  /** Total dot budget each side draws respawns from. */
  reinforcementPool: number;
  /**
   * Every side respawns without limit, so no side can ground out; `reinforcementPool`
   * and any per-side pool are ignored. Set by the skirmish reinforcements setting
   * (`withReinforcements`); absent ⇒ the pools are finite.
   */
  unlimitedReinforcements?: true;
  /** Seconds a dead dot waits before respawning. */
  respawnDelay: number;
  /** How fast presence advances a capture point's clock. */
  captureRate: number;
  /** The most dots on a point that count toward its clock; unlimited when absent. */
  captureCrowd?: number;
  /**
   * A campaign mission plays by manoeuvre combat (snappy steering, halted dots that
   * close on a foe nearby, flank and envelopment damage) rather than the classic rules
   * missions were first balanced on. Skirmish always plays by manoeuvre combat; a
   * mission opts in once it is retuned. Absent ⇒ classic for a mission.
   */
  manoeuvre?: boolean;
  /**
   * How much sooner a side's dead respawn for each capture point it owns: the delay
   * is `respawnDelay / (1 + respawnPerPoint × points owned)`, fixed at the death. A
   * mild snowball that turns holding ground into numbers; none when absent.
   */
  respawnPerPoint?: number;
  /**
   * Reserve-pool replacements walk in over the map edge nearest their muster instead of
   * appearing there (the respawn half of `Ruleset.arrivals`, for matches with or without a
   * ruleset). Off when absent.
   */
  arrivals?: true;
  /** One side's guards call one another to a fight (see {@link GuardAlert}); no guard does when absent. */
  guardAlert?: GuardAlert;
  /** One side's guards counter-attack its lookouts and lost points (see {@link GuardCounter}); none do when absent. */
  guardCounter?: GuardCounter;
  /** Match time limit in seconds (the buzzer). */
  timeLimit: number;
  /** Starting on-field dots per participant. */
  armySize: number;
  /** Spacing between seeded dots, in world units. */
  startSpacing: number;
  /**
   * Per-side overrides of `armySize` (still per participant) and
   * `reinforcementPool` — e.g. a small, finite player force against a large,
   * respawning enemy. A side or field left out uses the global value; absent
   * entirely ⇒ symmetric forces. Once any side has a pool, every side can ground
   * out, including one fielding only civilians.
   */
  sideForces?: Record<SideId, SideForces>;
  /** Villages that raise companies for their holder (on by default on procedural skirmish maps); none when absent. */
  villages?: VillageRules;
}

/**
 * Guards that call for help: a guard of `side` with a foe on its own ground calls every
 * combatant guard of its side posted within `radius` of its post, itself included. A
 * called guard goes for a foe up to `chase` past its own ground (past it only one in its
 * line of sight) for a few seconds after the last call, then walks home. A called guard
 * passes no call on.
 */
export interface GuardAlert {
  side: SideId;
  radius: number;
  chase: number;
}

/**
 * Guards that counter-attack: once foes have stood `delay` seconds on one of `side`'s
 * spots — a lookout region, or a capture point the side has held — every idle combatant
 * guard of the side posted within `radius` of the spot comes off its post to dig in on
 * it, and walks home once it has been clear a while. A guard with a foe on its own
 * ground, or already answering a call, stays where it is.
 */
export interface GuardCounter {
  side: SideId;
  radius: number;
  delay: number;
}

/** One side's force overrides (see {@link Tuning.sideForces}). */
export interface SideForces {
  armySize?: number;
  reinforcementPool?: number;
}

/** The serializable spine of a match — the one thing every launch route rebuilds from. */
export interface MatchDefinition {
  /** Format version, for replay migration. Starts at 1. */
  version: number;
  /** Drives the procedural map fill and all sim determinism. */
  seed: number;
  /** Which `ModeDefinition` produced this match (HUD + AI objective lookup). */
  modeId: string;
  /** The alliances in the match. */
  sides: Side[];
  /** The controllers, each assigned to a side. */
  participants: Participant[];
  /** Global sim knobs. */
  tuning: Tuning;
  /**
   * The resolved win/scoring rules, snapshotted from the mode at match setup. When
   * present the sim resolves victory through it; when absent (today's default 1v1)
   * the sim falls back to its built-in capture/buzzer resolution.
   */
  ruleset?: Ruleset;
  /**
   * The map, snapshotted from the mode's generated or authored map at setup. When
   * present the sim is built from these entities and spawn zones; when absent
   * (today's default 1v1) the map derives from `seed` at build time.
   */
  map?: MapData;
  /**
   * What each side knows of the map at the start. `hidden`: nothing beyond its own base;
   * ground, objectives and villages show (to the player and the AI alike) only once one of
   * the side's units has seen them, and routes through unscouted ground assume it is open.
   * `known`: the whole map is known and only enemy units outside sight are hidden. Absent:
   * `hidden` on a procedural map, `known` on a fixed one (see `matchFog` in app/match).
   */
  fog?: MatchFog;
}

/** A match's fog setting (see {@link MatchDefinition.fog}). */
export type MatchFog = 'hidden' | 'known';

/** Current `MatchDefinition` format version. */
export const MATCH_DEFINITION_VERSION = 1;

/** The mode id of today's linear 5-point control game. */
export const LINEAR_CP_MODE_ID = 'linear-cp';

/**
 * The default global tuning — placeholder dials shared by solo and the server,
 * retuned once the game is played on a real screen.
 */
export const DEFAULT_TUNING: Tuning = {
  reinforcementPool: 40,
  respawnDelay: 3,
  captureRate: 0.15,
  timeLimit: 600,
  armySize: 24,
  startSpacing: 2.2,
};

const POINT_CAPTURE_SECONDS = 4;
const POINT_CAPTURE_CROWD = 6;

/**
 * Skirmish tuning: the defaults plus the pacing every skirmish (solo, online, arena)
 * plays at — a point counts at most six dots toward its clock, so a capture takes a
 * readable few seconds however many pile on, and holding points brings reinforcements
 * up sooner. Campaign missions keep {@link DEFAULT_TUNING} and their own overrides.
 */
export const SKIRMISH_TUNING: Tuning = {
  ...DEFAULT_TUNING,
  maxSpeed: 11,
  captureRate: 1 / (POINT_CAPTURE_SECONDS * POINT_CAPTURE_CROWD),
  captureCrowd: POINT_CAPTURE_CROWD,
  respawnPerPoint: 0.25,
  // The reinforcements setting's default (`DEFAULT_REINFORCEMENTS`); players may pick another.
  reinforcementPool: 100,
  arrivals: true,
};

/**
 * The two default sides: `'A'` and `'B'` with the render palette's colors.
 * Keeping the ids `'A'`/`'B'` lets today's two-side sim and existing seeds/logs
 * consume the definition unchanged.
 */
/** The two default 1v1 sides and their render colours. */
export const DEFAULT_SIDE_A: Side = { id: 'A', color: '#3b82f6' };
export const DEFAULT_SIDE_B: Side = { id: 'B', color: '#ef4444' };

/** The default two humans, one per side — the pure 1v1 roster. */
const DEFAULT_PARTICIPANTS: readonly Participant[] = [
  { id: 'A', side: 'A', kind: 'human' },
  { id: 'B', side: 'B', kind: 'human' },
];

/** Deep-copy a `Tuning` so callers cannot alias it across a boundary. */
export function cloneTuning(tuning: Tuning): Tuning {
  const copy: Tuning = { ...tuning };
  if (tuning.guardAlert !== undefined) copy.guardAlert = { ...tuning.guardAlert };
  if (tuning.guardCounter !== undefined) copy.guardCounter = { ...tuning.guardCounter };
  if (tuning.villages !== undefined) copy.villages = cloneVillageRules(tuning.villages);
  if (tuning.sideForces !== undefined) {
    copy.sideForces = Object.fromEntries(
      Object.entries(tuning.sideForces).map(([side, forces]) => [side, { ...forces }]),
    );
  }
  return copy;
}

/** Deep-copy a `Side` (drops `role` when absent so copies compare equal). */
function cloneSide(side: Side): Side {
  return side.role === undefined
    ? { id: side.id, color: side.color }
    : { id: side.id, color: side.color, role: side.role };
}

/** Deep-copy a `Participant` (drops `aiTier` when absent so copies compare equal). */
function cloneParticipant(participant: Participant): Participant {
  const copy: Participant = { id: participant.id, side: participant.side, kind: participant.kind };
  if (participant.aiTier !== undefined) copy.aiTier = participant.aiTier;
  return copy;
}

/**
 * A side's starting reinforcement pool: `Infinity` with unlimited reinforcements, else
 * its `sideForces` override, else the global one.
 */
export function reinforcementPoolFor(
  tuning: Pick<Tuning, 'reinforcementPool' | 'sideForces' | 'unlimitedReinforcements'>,
  side: SideId,
): number {
  if (tuning.unlimitedReinforcements === true) return Infinity;
  return tuning.sideForces?.[side]?.reinforcementPool ?? tuning.reinforcementPool;
}

/**
 * Deep-copy a `MatchDefinition` — every nested array and record is copied, so a
 * sender mutating the original after handing it over cannot reach the recipient.
 * Hand-written (the codebase idiom; the DOM-free core has no `structuredClone`
 * types) and kept in step with the fields above.
 */
export function cloneMatchDefinition(def: MatchDefinition): MatchDefinition {
  const copy: MatchDefinition = {
    version: def.version,
    seed: def.seed,
    modeId: def.modeId,
    sides: def.sides.map(cloneSide),
    participants: def.participants.map(cloneParticipant),
    tuning: cloneTuning(def.tuning),
  };
  if (def.ruleset !== undefined) copy.ruleset = cloneRuleset(def.ruleset);
  if (def.map !== undefined) copy.map = cloneMapData(def.map);
  if (def.fog !== undefined) copy.fog = def.fog;
  return copy;
}

/**
 * Build the default linear-cp (today's 5-point control) `MatchDefinition` for a
 * seed. Defaults to the skirmish tuning and a two-human 1v1 roster; callers pass
 * `participants` to mark AI slots (solo, arena) or a custom `tuning`. All nested
 * data is freshly copied, so the returned definition owns its own state.
 */
export function linearCpMatchDefinition(params: {
  seed: number;
  tuning?: Tuning;
  participants?: readonly Participant[];
}): MatchDefinition {
  return {
    version: MATCH_DEFINITION_VERSION,
    seed: params.seed,
    modeId: LINEAR_CP_MODE_ID,
    sides: [cloneSide(DEFAULT_SIDE_A), cloneSide(DEFAULT_SIDE_B)],
    participants: (params.participants ?? DEFAULT_PARTICIPANTS).map(cloneParticipant),
    tuning: cloneTuning(params.tuning ?? SKIRMISH_TUNING),
  };
}

/**
 * A single participant per side, built from the two default sides — a helper for
 * the common 1v1 rosters (solo = human + AI, arena = AI + AI). `sideKinds` maps
 * each default side id to its controller kind and (for AI) tier.
 */
export function twoSideParticipants(
  a: { kind: 'human' } | { kind: 'ai'; aiTier: AiTier },
  b: { kind: 'human' } | { kind: 'ai'; aiTier: AiTier },
): Participant[] {
  const make = (id: SideId, spec: { kind: 'human' } | { kind: 'ai'; aiTier: AiTier }): Participant =>
    spec.kind === 'human' ? { id, side: id, kind: 'human' } : { id, side: id, kind: 'ai', aiTier: spec.aiTier };
  return [make('A', a), make('B', b)];
}
