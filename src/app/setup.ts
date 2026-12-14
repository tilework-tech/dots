/**
 * The match-setup builder (spec §1.9): the one place a full `MatchDefinition` is
 * minted from a lobby-style choice of mode + side layout + a generated or authored
 * map. Solo, online, and replay all consume the resulting definition, so one setup
 * path feeds every launch route. Pure and DOM-free (headless and browser share it),
 * deterministic (a function of the inputs plus the injected `seed`; no wall clock,
 * no `Math.random`, ascending-id tie-breaks), and it snapshots the mode's ruleset
 * and the map into the definition so replays never re-derive them from the registry.
 *
 * This is the composition seam that wires the mode registry, the authored map
 * catalogue, the map format, the map validator, and the objective AI
 * together; it depends on both `core` and `modes` (modes depend inward on core only,
 * so there is no cycle).
 */

import {
  capturePointsOf,
  cloneMapData,
  cloneTuning,
  SKIRMISH_TUNING,
  MATCH_DEFINITION_VERSION,
  placeVillages,
  withVillageScenery,
  validateMap,
  VILLAGE_DEFAULTS,
  withReinforcements,
} from '../core/index';
import { DEFAULT_REINFORCEMENTS } from '../core/reinforcements';
import { DEFAULT_FOG, rollSeed } from './map-choice';
import { DEFAULT_VILLAGE_COUNT, parseVillageCount } from '../core/villages';
import type { VillageCount } from '../core/villages';
import type {
  AiTier,
  MapData,
  MatchFog,
  MatchDefinition,
  ObjectivesFor,
  Participant,
  ReinforcementChoice,
  Side,
  SideId,
  Theme,
  Tuning,
} from '../core/index';
import { getMode, hasMode, mapRequirementsFor } from '../modes/index';
import type { ModeDefinition, SideLayout } from '../modes/index';
import { authoredMap } from '../core/authored-maps';
import type { MapSize } from '../core/procedural/size';
import { proceduralMap } from '../core/procedural/generate';
import { COLORS, SIDE_COLORS } from '../render/colors';

/** Side ids in assignment order — up to six alliances (spec §1.2). */
export const SIDE_IDS: readonly SideId[] = ['A', 'B', 'C', 'D', 'E', 'F'];

/** Shipped symmetric modes must preserve fair gameplay geometry. */
const SYMMETRIC_MODES: ReadonlySet<string> = new Set(['linear-cp', 'koth', 'koth-satellites', 'domination', 'ctf']);

/** The inputs the lobby (or solo/arena) chooses a match from. */
export interface MatchSetupParams {
  /** The mode id (`'linear-cp' | 'koth' | ...`). */
  modeId: string;
  /** Named map from the mode’s authored rotation. */
  mapId?: string;
  /** Simulation seed; selects a fixed catalogue entry for authored modes. */
  seed: number;
  /** The side/participant shape (alliances × controllers each). */
  layout: SideLayout;
  /** How many of the slots are humans; the rest are backfilled with AI. */
  humanCount: number;
  /** The tier the backfilled AI plays at. */
  aiTier: AiTier;
  /** Global sim knobs; defaults to `SKIRMISH_TUNING`. */
  tuning?: Tuning;
  /** The reinforcements setting, applied over `tuning`; absent keeps the tuning's own pools. */
  reinforcements?: ReinforcementChoice;
  /** Explicit authored geometry; takes precedence over the mode’s catalogue. */
  map?: MapData;
  /**
   * Theme preference for procedural modes. Registered modes use their authored rotations
   * (or an explicit map), so a saved legacy theme preference does not alter it.
   */
  theme?: Theme;
  /** Legacy generator option, retained for callers; authored maps do not retry. */
  maxAttempts?: number;
  /** The fog the player picked; unset leaves it to the map (`matchFog`). */
  fog?: MatchFog;
}

/** A minted definition, or a structured reason the lobby can surface without crashing. */
export type MatchSetupResult = { ok: true; def: MatchDefinition } | { ok: false; reason: string };

/** Whether a mode accepts the given side layout. */
function supportsLayout(mode: ModeDefinition, layout: SideLayout): boolean {
  return mode.validSideLayouts.some((l) => l.sides === layout.sides && l.perSide === layout.perSide);
}

/**
 * The match's sides: N alliances from the palette. `attack-defend` tags the first
 * side attacker and the second defender (its ruleset resolves roles from these).
 */
export function buildSides(layout: SideLayout, modeId: string): Side[] {
  const sides = SIDE_IDS.slice(0, layout.sides).map(
    (id): Side => ({ id, color: SIDE_COLORS[id] ?? COLORS.neutral }),
  );
  if (modeId === 'attack-defend' && sides.length >= 2) {
    sides[0]!.role = 'attacker';
    sides[1]!.role = 'defender';
  }
  return sides;
}

/**
 * Build the participant roster with AI backfill (spec §1.9). The `sides × perSide`
 * slots are dealt **round-robin across sides** (so the humans of an under-filled
 * lobby spread evenly, one per side before a second lands on any), humans first up
 * to `humanCount`, the remainder AI at `aiTier`. Ids are the bare side id when there
 * is one controller per side (so a 1v1 roster is `'A'`/`'B'`) and `${side}${slot}`
 * otherwise. Pure and deterministic (no RNG, ascending assignment order).
 */
export function buildParticipants(layout: SideLayout, humanCount: number, aiTier: AiTier): Participant[] {
  const sideIds = SIDE_IDS.slice(0, layout.sides);
  const total = layout.sides * layout.perSide;
  const humans = Math.max(0, Math.min(humanCount, total));
  const participants: Participant[] = [];
  for (let k = 0; k < total; k++) {
    const side = sideIds[k % layout.sides]!;
    const slot = Math.floor(k / layout.sides);
    const id = layout.perSide === 1 ? side : `${side}${slot}`;
    participants.push(k < humans ? { id, side, kind: 'human' } : { id, side, kind: 'ai', aiTier });
  }
  return participants;
}

/** Explicit custom maps win; otherwise use the mode's fixed, named rotation. */
function resolveMap(mode: ModeDefinition, params: MatchSetupParams): { ok: true; map: MapData } | { ok: false; reason: string } {
  if (params.map !== undefined) return { ok: true, map: cloneMapData(params.map) };
  const map = authoredMap(mode.id, params.seed, params.mapId);
  return map ? { ok: true, map } : { ok: false, reason: 'This map is unavailable. Choose another map.' };
}

/**
 * Mint a full `MatchDefinition` from the setup choice, or return a structured reason
 * (the lobby surfaces it, never a crash): the layout is validated against the mode's
 * `validSideLayouts`, the map is obtained (generated or authored) and gated through
 * the map validator, and the mode's ruleset is snapshotted into the definition.
 */
export function buildMatchDefinition(params: MatchSetupParams): MatchSetupResult {
  if (!hasMode(params.modeId)) {
    return { ok: false, reason: 'This mode is unavailable. Choose another mode.' };
  }
  const mode = getMode(params.modeId);
  const { layout } = params;
  if (!supportsLayout(mode, layout)) {
    return { ok: false, reason: `${mode.name} does not support ${layout.sides} teams of ${layout.perSide}. Choose a different mode.` };
  }

  const sides = buildSides(layout, mode.id);
  const sideIds = sides.map((s) => s.id);
  const base = { ...(params.tuning ?? SKIRMISH_TUNING), ...mode.tuning };
  const tuning = params.reinforcements === undefined ? base : withReinforcements(base, params.reinforcements);

  const resolved = resolveMap(mode, params);
  if (!resolved.ok) {
    return { ok: false, reason: resolved.reason };
  }
  const map = resolved.map;

  const requireSymmetry = params.map === undefined && SYMMETRIC_MODES.has(mode.id);
  const validation = validateMap(map, mapRequirementsFor(mode, sideIds, requireSymmetry));
  if (!validation.ok) {
    return { ok: false, reason: `This map cannot be used for ${mode.name}. Choose another map.` };
  }

  const def: MatchDefinition = {
    version: MATCH_DEFINITION_VERSION,
    seed: params.seed,
    modeId: mode.id,
    sides,
    participants: buildParticipants(layout, params.humanCount, params.aiTier),
    tuning: cloneTuning(tuning),
    ruleset: mode.buildRuleset(sides, map, tuning),
    map,
    ...(params.fog === undefined ? {} : { fog: params.fog }),
  };
  return { ok: true, def };
}

/**
 * The mode's AI objective producer for a definition — the seam that wires a mode's
 * objective list into an `AiController` (Slice H) for live play (the point modes'
 * `take`/`hold`, escort's `escort`/`deny`, ctf's `return`). `undefined` for any future
 * mode that ships no AI verbs yet.
 */
export function objectivesForDef(def: MatchDefinition): ObjectivesFor | undefined {
  return getMode(def.modeId).objectivesFor;
}

/** Launch the selected authored battlefield with one human and one AI, at the chosen reinforcements. */
export function soloMatchDefinition(
  modeId: string,
  seed: number,
  difficulty: AiTier,
  map?: MapData,
  theme?: Theme,
  mapId?: string,
  reinforcements?: ReinforcementChoice,
  fog?: MatchFog,
): MatchSetupResult {
  return buildMatchDefinition({
    ...(reinforcements === undefined ? {} : { reinforcements }),
    ...(fog === undefined ? {} : { fog }),
    modeId,
    seed,
    layout: { sides: 2, perSide: 1 },
    humanCount: 1,
    aiTier: difficulty,
    map,
    theme,
    mapId,
  });
}

/**
 * A solo match on the procedural map for `seed`: the seed is both the map's and the match's,
 * so the seed and size rebuild the whole match. Villages are on (`count` of them) unless
 * `villages` is `'off'`.
 */
export function proceduralMatchDefinition(
  modeId: string,
  seed: number,
  difficulty: AiTier,
  reinforcements?: ReinforcementChoice,
  villages: VillageOption = 'extra',
  fog?: MatchFog,
  count: VillageCount = DEFAULT_VILLAGE_COUNT,
  size: MapSize = 'normal',
): MatchSetupResult {
  if (!hasMode(modeId)) return { ok: false, reason: 'This mode is unavailable. Choose another mode.' };
  const result = soloMatchDefinition(modeId, seed, difficulty, proceduralMap(modeId, seed, size), undefined, undefined, reinforcements, fog);
  return result.ok && villages !== 'off' ? { ok: true, def: withVillages(result.def, villages, count) } : result;
}

export const QUICK_START_DIFFICULTY = 'medium';

/** Roll only on activation, independently of the player's saved setup and typed seed. */
export function quickStartMatch(random: () => number): MatchSetupResult {
  // Some maps may have room for fewer sites than requested.
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = proceduralMatchDefinition('domination', rollSeed(random), QUICK_START_DIFFICULTY,
      DEFAULT_REINFORCEMENTS, 'extra', DEFAULT_FOG.random, 4);
    if (result.ok && result.def.tuning.villages?.sites.length === 4) return result;
  }
  return { ok: false, reason: 'Could not generate a Domination map with four villages.' };
}

/**
 * A solo match on a fixed (authored) map with `count` villages placed on it, as Play vs AI
 * starts one.
 */
export function fixedMatchDefinition(
  modeId: string,
  seed: number,
  difficulty: AiTier,
  mapId: string,
  reinforcements?: ReinforcementChoice,
  fog?: MatchFog,
  count: VillageCount = DEFAULT_VILLAGE_COUNT,
): MatchSetupResult {
  const result = soloMatchDefinition(modeId, seed, difficulty, undefined, undefined, mapId, reinforcements, fog);
  return result.ok ? { ok: true, def: withVillages(result.def, 'extra', count) } : result;
}

/**
 * Villages on a procedural map: `'extra'` (the default) adds them on top of the reinforcement
 * pool; `'replace'` makes them the only source of new men (the pool is emptied); `'off'` plays
 * without them.
 */
export type VillageOption = 'extra' | 'replace' | 'off';

/** Parse the dev `&villages` URL value: absent ⇒ `'extra'`, `=replace` ⇒ `'replace'`, `=off` ⇒ `'off'`. */
export function parseVillageOption(params: URLSearchParams): VillageOption {
  const value = params.get('villages');
  return value === 'replace' || value === 'off' ? value : 'extra';
}

/** The dev `&village-count=N` URL value, or `null` when absent or not one of the village counts. */
export function parseVillageCountParam(params: URLSearchParams): VillageCount | null {
  return parseVillageCount(params.get('village-count'));
}

/**
 * The definition with `count` villages placed on its two-side map, fixed or procedural
 * (unchanged when the count is 0, none fit, or there is no map).
 */
export function withVillages(def: MatchDefinition, option: Exclude<VillageOption, 'off'>, count: VillageCount = DEFAULT_VILLAGE_COUNT): MatchDefinition {
  if (count === 0 || def.map === undefined || def.sides.length !== 2 || !VILLAGE_MODES.has(def.modeId)) return def;
  const sites = placeVillages(def.map, [def.sides[0]!.id, def.sides[1]!.id], count, def.modeId === 'attack-defend', def.ruleset?.assault?.barrierX);
  if (sites.length === 0) return def;
  const tuning: Tuning = { ...cloneTuning(def.tuning), villages: { sites, ...VILLAGE_DEFAULTS } };
  const map = withVillageScenery(def.map, sites);
  if (option === 'replace') {
    tuning.reinforcementPool = 0;
    delete tuning.unlimitedReinforcements;
  }
  return { ...def, tuning, map };
}

/** The skirmish modes that play with villages, on fixed and procedural maps (koth-satellites keeps its posts instead). */
export const VILLAGE_MODES: ReadonlySet<string> = new Set(['linear-cp', 'koth', 'domination', 'attack-defend', 'escort', 'ctf']);

/**
 * Ground that stays on show under dark fog for a match with forward musters: each muster
 * point's road in from the map edge and the place name beside it, so a player can read where
 * a held post brings reinforcements in. Render-only; empty for every other match.
 */
export function musterLandmarks(def: MatchDefinition): { pos: { x: number; y: number }; radius: number }[] {
  const ids = def.ruleset?.musters?.pointIds ?? [];
  if (ids.length === 0 || def.map === undefined) return [];
  const posts = capturePointsOf(def.map).filter((p) => ids.includes(p.id));
  const scenery = def.map.presentation?.scenery ?? [];
  const out: { pos: { x: number; y: number }; radius: number }[] = [];
  const near = (a: { x: number; y: number }, b: { x: number; y: number }, r: number): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= r;
  for (const s of scenery) {
    if (s.kind === 'road' && posts.some((p) => near(s.points[s.points.length - 1]!, p.pos, 0.5))) {
      for (let i = 1; i < s.points.length; i++) {
        const a = s.points[i - 1]!;
        const b = s.points[i]!;
        const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4));
        for (let k = 0; k <= steps; k++) out.push({ pos: { x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }, radius: 4 });
      }
    }
    if (s.kind === 'label' && posts.some((p) => near(s.pos, p.pos, p.radius + 12))) out.push({ pos: { ...s.pos }, radius: 9 });
  }
  return out;
}
