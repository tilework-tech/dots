/**
 * The ruleset contracts (spec §1.5) — the data that makes a match's win and
 * scoring logic *configuration* rather than code. A `Ruleset` is a small closed
 * vocabulary of round timers, per-side control-score accrual, and
 * condition→effect triggers; a *win* is just a trigger whose effect is
 * `declareVictory`. Plain serializable data (no functions, no class instances):
 * the mode snapshots one into the `MatchDefinition`, and the pure evaluator in
 * `rules-engine.ts` runs it inside the deterministic sim, once per tick.
 *
 * This module owns only the *types*; the evaluator (`rules-engine.ts`) and the sim
 * (`simulation.ts`) give them behavior. `hud` is render-only metadata: the sim
 * never reads it, so it can never affect determinism.
 */

import type { SideId } from './matchdef';

/** A complete ruleset: the timers, the optional scoring rule, the triggers, and render metadata. */
export interface Ruleset {
  /** Optional two-leg assault match; each side attacks the same course once. */
  assault?: {
    kind: 'attack-defend' | 'escort';
    attacker: SideId;
    setupTicks: number;
    roundTicks: number;
    overtimeTicks: number;
    /** Use the two map deployments for both legs. Absent on recordings with moving stage spawns. */
    roleSpawns?: true;
    /** The public west/east setup boundary. Older recordings hold attackers in place instead. */
    barrierX?: number;
    /** Escort awards full distance when the exhausted defence is outnumbered. */
    autoDelivery?: true;
  };
  /** Global round timers (countdown only), counted in ticks. */
  timers: TimerDef[];
  /** Optional per-side control-score accrual (KOTH / domination). */
  scoring?: ScoringRule;
  /** Triggers, evaluated once per tick in ascending `id` order. */
  triggers: Trigger[];
  /** Objective / HUD text — read only by the render layer, never by the sim. */
  hud?: HudMeta;
  /**
   * `'enter'`: nothing new appears on the field. A `spawnUnits` wave and a reserve-pool
   * respawn start beyond the map edge nearest where they are wanted (or beside an
   * authored `enter` region, and through it), file in as a column, and take up their
   * orders once they reach the spot they would have appeared on. Off (appear in place) when absent.
   */
  arrivals?: 'enter';
  /** Losses that come one at a time, and only once their threat has been in sight a while; see {@link LossPool}. */
  lossPools?: LossPool[];
  /**
   * Forward musters: while a side owns one of these points and no foe stands on it, its
   * reserve-pool replacements walk in over the map edge nearest that point and gather on it
   * (the owned one nearest the side's army when it holds several). Otherwise they come up
   * from the rear as usual, and owning points never moves a side's muster. Absent ⇒ the
   * usual lane musters.
   */
  musters?: { pointIds: string[] };
}

/**
 * A loss counter's pool (the refugees, the rams) with a window to answer each loss: a
 * dot of `side` and `role` can fall at most once every `minGap` seconds, and none falls
 * before `warn` seconds after an enemy soldier first came within sight of any of
 * `side`'s dots. A pool dot struck down while its pool is shut stays on its feet at a
 * sliver of health, still under the blows.
 */
export interface LossPool {
  side: SideId;
  role: 'combatant' | 'civilian';
  minGap: number;
  warn?: number;
}

/**
 * A global countdown from `startTicks` ticks (KOTH / domination are score accrual, see
 * {@link ScoringRule}, not countdowns). A `round` timer is a buzzer: run out with the match
 * unresolved, it is overtime. A `clock` counts down the same way but is only an objective's
 * clock — run out, the match simply goes on.
 */
export interface TimerDef {
  id: string;
  kind: 'round' | 'clock';
  startTicks: number;
}

/**
 * Per-side control-score accrual (spec §1.5, R-2 / R-6). Each tick, a side accrues
 * `perPointPerTick` for every qualifying capture point it owns that is not
 * contested; the rate therefore scales with the count of points held (domination).
 * The first side to reach `target` wins via a `sideScoreAtLeast` trigger. Score
 * pauses on contest / loss and **never resets** (TF2-KOTH feel). `pointIds`
 * omitted ⇒ every capture point qualifies.
 */
export interface ScoringRule {
  pointIds?: string[];
  /** Per-point multiplier on `perPointPerTick` (a satellite worth a quarter of the hill); 1 when absent. */
  pointWeights?: Record<string, number>;
  perPointPerTick: number;
  /**
   * Whole-number scoring in integer sub-units: `perPointPerTick` (times any weight) is
   * banked in sub-units, and the score is the whole number of `unitsPerScore` banked, so
   * a rate like 50 a second at 60 ticks a second stays exact for lockstep. Absent ⇒ the
   * score accrues `perPointPerTick` directly (the old 1-a-tick rule old replays carry).
   */
  unitsPerScore?: number;
  target: number;
  /** When true, accrual pauses for a point while two or more sides are present on it. */
  pauseWhenContested: boolean;
  /**
   * `'majority'`: a contested point keeps paying its owner while the owner has more living
   * men on it than any other side, and pauses once another side matches or outnumbers it.
   * Absent ⇒ any foe present pauses it.
   */
  contest?: 'majority';
}

/**
 * When a trigger is evaluated: every tick, or on the tick after an `emitEvent`
 * effect names its event (next-tick delivery, so a trigger that re-emits its own
 * event fires once per tick rather than looping within one). An event is not kept:
 * a listener that is disabled, spent, or whose conditions fail on the delivery tick
 * misses it.
 */
export type TriggerWhen = 'everyTick' | { event: string };

/**
 * A condition→effect rule. Conditions are AND'd; effects run in list order. `once`
 * fires it at most once; `enabled` gates it until another trigger activates it.
 * Triggers are evaluated in ascending `id` order so the outcome is a pure function
 * of the ruleset (deterministic same-tick tie-break: lowest id wins).
 */
export interface Trigger {
  id: string;
  when: TriggerWhen;
  conditions: Condition[];
  effects: Effect[];
  once: boolean;
  enabled: boolean;
}

/** The closed condition vocabulary the engine can test each tick. */
export type Condition =
  | { kind: 'pointOwnedBy'; pointId: string; side: SideId }
  | { kind: 'countPointsOwnedBy'; side: SideId; atLeast: number }
  | { kind: 'sideScoreAtLeast'; side: SideId; atLeast: number }
  | { kind: 'roundTimerExpired'; timerId: string }
  | { kind: 'roundTimerAtMost'; timerId: string; ticks: number }
  | { kind: 'payloadAtGoal'; payloadId: string }
  | { kind: 'payloadPushed'; payloadId: string }
  | { kind: 'sideFlagCaptures'; side: SideId; atLeast: number }
  | { kind: 'anyFlagCarried' }
  | { kind: 'flagDropped'; entityId: string }
  /** The flag, payload cart or living authored unit `entityId` is inside region `regionId`. */
  | { kind: 'entityInRegion'; entityId: string; regionId: string }
  | { kind: 'entityAlive'; entityId: string }
  | { kind: 'entityDestroyed'; entityId: string }
  | { kind: 'countInRegion'; side: SideId; regionId: string; atLeast: number; role?: 'combatant' | 'civilian' }
  /** A living dot of `side` (of `role`, when given) within `radius` of the living unit placed from `entityId` — a watch that moves with its unit. */
  | { kind: 'sideNearEntity'; entityId: string; side: SideId; radius: number; role?: 'combatant' | 'civilian' }
  | { kind: 'forceExhausted'; side: SideId }
  /** No living dot of `side` (of `role`, when given) stands on the field — outside `exceptRegionId`, when given. Dots yet to be spawned do not count. */
  | { kind: 'noneOnField'; side: SideId; role?: 'combatant' | 'civilian'; exceptRegionId?: string }
  | { kind: 'evacuatedAtLeast'; side: SideId; atLeast: number; role?: 'combatant' | 'civilian' }
  | { kind: 'lostAtLeast'; side: SideId; atLeast: number; role?: 'combatant' | 'civilian' }
  | { kind: 'timerElapsed'; ticks: number }
  | { kind: 'and'; children: Condition[] }
  | { kind: 'or'; children: Condition[] }
  | { kind: 'not'; child: Condition };

/** A route chosen at dispatch by the number of opposing dots in its watch region. */
export interface RouteOption { watch: string; route: string[] }

/**
 * The closed effect vocabulary the engine can apply when a trigger fires. The three
 * terminal effects carry an optional authored `reason`: the mode-supplied outcome
 * token (`'capture' | 'buzzer' | ...`, spec §1.5) the `MatchResult` reports; when
 * omitted the engine falls back to the firing trigger's id.
 *
 * `spawnUnits` fields `count` extra dots of a side (outside its reinforcement pool)
 * in a region; with a `route` (region ids, in order) the wave marches through each
 * region's centre and takes no orders until it reaches the last one; with `hunt` it
 * never takes orders at all and, once its route is done (at once, with none), hunts the
 * nearest foe until it dies — with `quarry: 'civilian'`, the nearest of the enemy's
 * civilians while any are left (raiders after carts); with `guard` each dot digs in where
 * its route ends (where it spawned, with none), a guard post of that radius like an
 * authored guard: it takes no orders and goes only for a foe within its reach (a wave
 * hunts or digs in, never both); with `engage` a routed wave turns on any foe that comes
 * within that reach on the way, and goes on along its route once the foe is down or
 * gone; a `free` wave's route is only its first order — it takes its side's orders on the
 * way and holds where the route ends if none comes. `evacuate` takes a side's living dots in a region off
 * the field — a removal, not a death — and adds them to the side's evacuated tally,
 * which `evacuatedAtLeast` reads. `march` sets a side's living dots (of `role`, when
 * given) standing in a region off along a `route`: they file through each region's
 * centre and form up on the last in a compact grid, taking no orders until they arrive —
 * dug-in dots included, which leave their posts for good (wagons waiting at a ford, sent
 * over at their time); with `guard` they dig in where they form up, as a routed wave does
 * (an outpost falling back into its gate); a `free` march takes its side's orders on the
 * way instead (help set loose). Hunters are never taken; wild animals run the
 * route as a stampede, heedless of threats, and graze where it ends (a herd breaking for a ridge).
 *
 * `setObstacles` switches the listed obstacles on (they block and are drawn) or off — a
 * bridge blown, a gate shut or opened. A dot left standing on newly blocked ground moves
 * to the nearest open cell, and every route still being walked is threaded afresh.
 *
 * `setObjective` replaces the player-facing current objective (see
 * {@link ObjectiveCounter}); a goal with several parts counts each, `counter` first and
 * then every one in `also`. It changes no world state and never ends the match.
 */
/** Combatants required near a scripted marcher before it advances. */
export interface EscortRequirement {
  side: SideId;
  radius: number;
  atLeast: number;
  /** Clear the requirement when an escort first arrives; otherwise require it throughout the route. */
  departureOnly?: true;
}

export type Effect =
  | { kind: 'declareVictory'; side: SideId; reason?: string }
  | { kind: 'declareDefeat'; side: SideId; reason?: string }
  | { kind: 'endMatch'; reason?: string }
  | { kind: 'startTimer'; timerId: string }
  | { kind: 'stopTimer'; timerId: string }
  | { kind: 'addTime'; timerId: string; ticks: number }
  | { kind: 'setPointLocked'; pointId: string; locked: boolean }
  | { kind: 'setCapturable'; pointId: string; sides: SideId[] | 'all' }
  /** Hand a capture point to `side` outright, ending any capture under way on it. */
  | { kind: 'setOwner'; pointId: string; side: SideId }
  | { kind: 'resetFlag'; flagId: string }
  | { kind: 'activateTrigger'; triggerId: string }
  | { kind: 'deactivateTrigger'; triggerId: string }
  | { kind: 'emitEvent'; event: string }
  | { kind: 'notify'; text: string; seconds?: number }
  | {
      kind: 'spawnUnits';
      side: SideId;
      regionId: string;
      count: number;
      role?: 'combatant' | 'civilian';
      route?: string[];
      /** Choose watched presence at dispatch; default fewest, with authored-order ties. */
      routeOptions?: RouteOption[];
      routeChoice?: 'most-defended';
      hunt?: true;
      quarry?: 'civilian';
      guard?: number;
      /** The share of the normal top speed the wave moves at, in (0, 1] (e.g. slow wagons); the normal pace when absent. */
      speed?: number;
      /** A wave of wounded civilians: half pace for good, standing still while hit. */
      wounded?: true;
      /** How near a foe must come for a routed wave to turn on him on the way; it never turns aside when absent. */
      engage?: number;
      /** The route is only the wave's first order: it takes its side's orders on the way (a reinforcement in the player's hands). */
      free?: true;
      /** A free routed wave waits for its first order, then resumes its route if none comes before this delay. */
      holdSeconds?: number;
      escort?: EscortRequirement;
      /** Until ordered, each of the wave walks after the nearest of its side's soldiers (men joining a party, e.g. freed prisoners). */
      follow?: true;
      /**
       * With `Ruleset.arrivals`, how the wave reaches its region: a region id brings it in over
       * the map edge nearest that region and through it (a road, a gate, a railhead);
       * `false` fields it in place at once — only for a tally dot the same effects evacuate, or the
       * starting army fielded on the first tick.
       * Over the edge nearest the spawn region when absent.
       */
      enter?: string | false;
      /**
       * With `Ruleset.arrivals`, an in-world source the wave comes out of instead of the map
       * edge (a gaol door, a guardroom, a fort gate): its dots file out of that region's
       * centre one at a time and walk to their slots (a `follow` wave goes straight after
       * its side). Without arrivals the wave is fielded in its region as usual.
       */
      emerge?: string;
    }
  | { kind: 'evacuate'; side: SideId; regionId: string; role?: 'combatant' | 'civilian' }
  | { kind: 'march'; side: SideId; regionId: string; route?: string[]; routeOptions?: RouteOption[]; routeChoice?: 'most-defended'; role?: 'combatant' | 'civilian'; guard?: number; free?: true; escort?: EscortRequirement }
  /** Warn a fixed region, then damage dots of side inside it; aim at the most crowded listed region. */
  | { kind: 'bombard'; side: SideId; regionIds: string[]; dps: number; warnTicks: number; ticks: number }
  | { kind: 'setObstacles'; obstacleIds: string[]; active: boolean }
  /** Take every dot of `side` off watch (see an authored unit's `watch`): none follows a foe any more. */
  | { kind: 'endWatch'; side: SideId }
  /**
   * From now on the listed units (escorted characters, e.g. couriers whose escort leg begins)
   * keep behind the nearest group of their side's soldiers whenever not walking where they were
   * sent (`Dot.follower`'s escort mode); one on its way somewhere first finishes that walk.
   */
  | { kind: 'escortFollow'; entityIds: string[] }
  /** Draw the listed regions for the player, or stop drawing them (their render-only `marked` flag). */
  | { kind: 'setMarked'; regionIds: string[]; marked: boolean }
  | { kind: 'setObjective'; text: string; counter?: ObjectiveCounter; also?: ObjectiveCounter[] }
  /**
   * Characters speak to the player (render-only: the sim records the lines and never reads them).
   * An `order` says what to do (its `target` is ringed); other lines are chatter. Only an order
   * marked `pause` is read with the solo campaign paused (see `src/app/dialogue.ts`).
   */
  | { kind: 'say'; lines: DialogueLine[]; order?: true; pause?: true; target?: DialogueTarget };

/** One spoken line: the speaker is a portrait id (`public/art/portraits/manifest.json`). */
export interface DialogueLine { speaker: string; text: string }

/** What an order points the player at, highlighted on the map while it is the latest order. */
export type DialogueTarget = { regionId: string } | { entityId: string } | { pointId: string };

/**
 * A live progress counter on an objective, read from the same state the rules judge:
 * - `evacuated`: how many of `side`'s dots (of `role`, when given) have been
 *   evacuated, out of `target` (the tally `evacuatedAtLeast` reads);
 * - `pointsOwned`: how many of the listed capture points `side` owns, out of all of
 *   them (the ownership `pointOwnedBy` reads);
 * - `timer`: how many whole seconds a round timer has counted down, out of its length
 *   (the countdown `roundTimerExpired` reads) — a hold clock that pauses with the timer;
 * - `lost`: how many of `side`'s dots (of `role`, when given) have died, out of `target`
 *   (the tally `lostAtLeast` reads) — e.g. deer taken on a hunt;
 * - `inRegion`: how many of `side`'s living dots (of `role`, when given) stand in a region,
 *   out of `target` (the count `countInRegion` reads).
 *
 * `label` names what is counted (e.g. `wagons`) — needed when an objective counts several things.
 */
export type ObjectiveCounter = {
  label?: string;
  /** Where the counter is drawn on the map (render-only); a region or unit counter defaults to its own. */
  at?: DialogueTarget;
} & (
  /** Without a `target` it is a running tally: the HUD shows the count alone. */
  | { kind: 'evacuated'; side: SideId; target?: number; role?: 'combatant' | 'civilian' }
  /** Without a `target` it is a running tally (e.g. the enemy's wagons burned); the campaign requires one on the player's own losses, which are loss limits. */
  | { kind: 'lost'; side: SideId; target?: number; role?: 'combatant' | 'civilian' }
  | { kind: 'pointsOwned'; side: SideId; pointIds: string[] }
  | { kind: 'timer'; timerId: string }
  /** Without a `target` it is a running tally: the HUD shows the count alone. */
  | { kind: 'nearEntity'; entityId: string; side: SideId; radius: number; target?: number; role?: 'combatant' | 'civilian' }
  | { kind: 'inRegion'; side: SideId; regionId: string; target?: number; role?: 'combatant' | 'civilian' }
);

/**
 * Render-only HUD metadata; the sim never reads it. `outcomes` maps a match-end
 * `reason` to the line the result banner shows for it (e.g. a mission's
 * `outpostLost` → "The outpost fell").
 */
export interface HudMeta {
  outcomes?: Record<string, string>;
  /** Public progress at a landmark, including while its clock is paused. */
  regionTimerBars?: { regionId: string; timerId: string; label: string }[];
  /** New companies keep their muster marker until ordered or the interval ends. */
  reserveMarkers?: { regionId: string; fromSeconds: number; untilSeconds: number }[];
  /**
   * Rings drawn round authored units (by entity id) at the distance each notices dots of
   * the `watches` side — so the player can see how near is too near (e.g. watchmen whose
   * sighting raises an alarm). Render-only.
   */
  sightRings?: { entityId: string; radius: number; watches: SideId }[];
  /**
   * `'binding'`: the clock counts down to whichever loss deadline binds first — the time
   * limit, or a running timer whose run-out alone loses the match while its rule is armed —
   * rather than always to the time limit. Render-only.
   */
  clock?: 'binding';
}

/**
 * Deep-copy a `Ruleset` so a snapshot (e.g. inside a `MatchDefinition`) owns its
 * own nested arrays and condition trees; a later mutation of one cannot reach the
 * other. Hand-written (the core idiom; no `structuredClone` types), kept in step
 * with the vocabularies above.
 */
export function cloneRuleset(ruleset: Ruleset): Ruleset {
  const copy: Ruleset = {
    timers: ruleset.timers.map((t) => ({ ...t })),
    triggers: ruleset.triggers.map(cloneTrigger),
  };
  if (ruleset.assault !== undefined) copy.assault = { ...ruleset.assault };
  if (ruleset.arrivals !== undefined) copy.arrivals = ruleset.arrivals;
  if (ruleset.musters !== undefined) copy.musters = { pointIds: [...ruleset.musters.pointIds] };
  if (ruleset.lossPools !== undefined) copy.lossPools = ruleset.lossPools.map((p) => ({ ...p }));
  if (ruleset.scoring !== undefined) copy.scoring = cloneScoringRule(ruleset.scoring);
  if (ruleset.hud !== undefined) {
    copy.hud = {};
    if (ruleset.hud.regionTimerBars !== undefined) copy.hud.regionTimerBars = ruleset.hud.regionTimerBars.map(b => ({ ...b }));
    if (ruleset.hud.reserveMarkers !== undefined) copy.hud.reserveMarkers = ruleset.hud.reserveMarkers.map(b => ({ ...b }));
    if (ruleset.hud.outcomes !== undefined) copy.hud.outcomes = { ...ruleset.hud.outcomes };
    if (ruleset.hud.sightRings !== undefined) copy.hud.sightRings = ruleset.hud.sightRings.map((r) => ({ ...r }));
    if (ruleset.hud.clock !== undefined) copy.hud.clock = ruleset.hud.clock;
  }
  return copy;
}

function cloneScoringRule(s: ScoringRule): ScoringRule {
  const copy: ScoringRule = {
    perPointPerTick: s.perPointPerTick,
    target: s.target,
    pauseWhenContested: s.pauseWhenContested,
  };
  if (s.pointIds !== undefined) copy.pointIds = [...s.pointIds];
  if (s.pointWeights !== undefined) copy.pointWeights = { ...s.pointWeights };
  if (s.contest !== undefined) copy.contest = s.contest;
  if (s.unitsPerScore !== undefined) copy.unitsPerScore = s.unitsPerScore;
  return copy;
}

function cloneTrigger(t: Trigger): Trigger {
  return {
    id: t.id,
    when: typeof t.when === 'string' ? t.when : { event: t.when.event },
    conditions: t.conditions.map(cloneCondition),
    effects: t.effects.map(cloneEffect),
    once: t.once,
    enabled: t.enabled,
  };
}

function cloneCondition(c: Condition): Condition {
  switch (c.kind) {
    case 'and':
    case 'or':
      return { kind: c.kind, children: c.children.map(cloneCondition) };
    case 'not':
      return { kind: 'not', child: cloneCondition(c.child) };
    default:
      return { ...c };
  }
}

function cloneEffect(e: Effect): Effect {
  if (e.kind === 'setCapturable') {
    return { kind: 'setCapturable', pointId: e.pointId, sides: e.sides === 'all' ? 'all' : [...e.sides] };
  }
  if (e.kind === 'setObstacles') {
    return { kind: 'setObstacles', obstacleIds: [...e.obstacleIds], active: e.active };
  }
  if (e.kind === 'setMarked') {
    return { kind: 'setMarked', regionIds: [...e.regionIds], marked: e.marked };
  }
  if (e.kind === 'spawnUnits' || e.kind === 'march') {
    return { ...e,
      ...(e.escort === undefined ? {} : { escort: { ...e.escort } }),
      ...(e.route === undefined ? {} : { route: [...e.route] }),
      ...(e.routeOptions === undefined ? {} : { routeOptions: e.routeOptions.map(o => ({ watch: o.watch, route: [...o.route] })) }),
    };
  }
  if (e.kind === 'bombard') return { ...e, regionIds: [...e.regionIds] };
  if (e.kind === 'say') return { ...e, lines: e.lines.map(l => ({ ...l })), ...(e.target === undefined ? {} : { target: { ...e.target } }) };
  if (e.kind === 'setObjective') {
    const copy: Effect = { kind: 'setObjective', text: e.text };
    if (e.counter !== undefined) copy.counter = cloneObjectiveCounter(e.counter);
    if (e.also !== undefined) copy.also = e.also.map(cloneObjectiveCounter);
    return copy;
  }
  if (e.kind === 'escortFollow') return { kind: 'escortFollow', entityIds: [...e.entityIds] };
  return { ...e };
}

/** Deep-copy an objective counter (a `pointsOwned` counter owns its point list). */
export function cloneObjectiveCounter(c: ObjectiveCounter): ObjectiveCounter {
  const copy: ObjectiveCounter = c.kind === 'pointsOwned' ? { ...c, pointIds: [...c.pointIds] } : { ...c };
  if (c.at !== undefined) copy.at = { ...c.at };
  return copy;
}
