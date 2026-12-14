/**
 * The match HUD's presentation model: a pure, read-only projection of the
 * meta-game state the simulation tracks — the countdown, each side's reinforcement
 * pool and objective tallies, the attack/defend round, and the win/lose/draw
 * outcome — into the data an overlay needs to render. It holds no DOM or layout
 * knowledge: {@link hudViewModel} decides every string, colour, and visibility, and
 * the DOM binder that applies it (`src/app/hud-dom.ts`) is dumb glue. That split is
 * why the HUD's behaviour is unit-tested here without a browser.
 *
 * {@link HudSurface} stays the minimal text+rect drawing interface the sibling
 * canvas overlays (menu, lobby, playground) still draw through.
 */

import { reinforcementPoolFor } from '../core/index';
import type { Dot } from '../core/dot';
import type { MatchResult, MatchStatus, ObjectiveProgress, SideId, Tuning } from '../core/index';
import type { Condition, DialogueTarget, Effect, ObjectiveCounter, Ruleset } from '../core/ruleset';
import { teamColor } from './colors';

/** The subset of `CanvasRenderingContext2D` the canvas overlays use (text + filled rects). */
export interface HudSurface {
  fillStyle: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillText(text: string, x: number, y: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
}

/** One side's row of HUD status: its reinforcement pool plus its objective tallies. */
export interface HudSide {
  /** The side (alliance) this cell belongs to. */
  side: SideId;
  /** The color this side draws in (from the palette). */
  color: string;
  /** Remaining reinforcement pool. */
  pool: number;
  /** Control score (KOTH / domination); 0 when the mode does not score. */
  score: number;
  /** Flag captures (CTF); 0 otherwise. */
  captures: number;
}

/**
 * Merge a read-only {@link MatchStatus} snapshot with each side's reinforcement
 * pool into an ordered per-side HUD model — the one place `MatchStatus` becomes
 * render data. `pools` fixes the side set and order (ascending); a side the status
 * omits (no score / no captures yet) reads 0 for that tally. Pure and side-count
 * agnostic, so it drives the HUD for two sides or six.
 */
export function hudSidesFromStatus(
  status: MatchStatus,
  pools: readonly { side: SideId; pool: number }[],
): HudSide[] {
  return pools.map(({ side, pool }) => ({
    side,
    color: teamColor(side),
    pool,
    score: status.scores.find((e) => e.side === side)?.score ?? 0,
    captures: status.flagCaptures.find((e) => e.side === side)?.captures ?? 0,
  }));
}

/** The read-only match state a HUD frame is derived from. */
export interface HudView {
  /** Seconds remaining until the buzzer; `Infinity` when there is no time limit. */
  timeRemaining: number;
  /** The running ruleset timers (the match status's), read for a `hud.clock: 'binding'` mission. */
  timers?: readonly { id: string; remainingTicks: number }[];
  /** Per-side status cells, in ascending side order; laid out across the top. */
  sides: HudSide[];
  /** The local player's side, so the outcome and objective read from their perspective. */
  localTeam: SideId;
  /**
   * Attack/defend round state, when the active mode is an assault. The model turns
   * this into a compact objective readout (role, round, setup, target). `attacker`
   * is compared with {@link localTeam} to resolve the local role; `targetProgress`
   * is the benchmark to match (present only once a round has been recorded), and
   * `targetGoal` bounds it into a percentage when set (else it reads as raw points).
   */
  assault?: {
    round: number;
    totalRounds: number;
    attacker: SideId;
    setup: boolean;
    targetProgress: number | null;
    targetGoal: number | null;
    results?: NonNullable<MatchStatus['assault']>['results'];
  };
  /**
   * The mission's current objective (from the sim's match status), with its live
   * counter when it has one (and any further counters of a several-part goal in
   * `also`); absent outside missions or before one is set.
   */
  mission?: { text: string; progress: ObjectiveProgress | null; also?: ObjectiveProgress[] };
  /** Authored banner lines keyed by end `reason` (the ruleset's `hud.outcomes`); they win over the built-ins. */
  outcomes?: Record<string, string>;
  /**
   * The match's ruleset, read to tell which counters and capture points can lose
   * the match for {@link localTeam} and what each unlabelled counter counts.
   */
  ruleset?: Ruleset;
  /** Whether a ruleset trigger can still fire; a disarmed loss rule raises no warning. All armed when absent. */
  armed?: (triggerId: string) => boolean;
  /** The capture points and who stands on each (see {@link hudPoints}). */
  points?: readonly HudPoint[];
  /** The capture clock: progress per second per dot standing on a point, up to `crowd` dots. */
  capture?: { rate: number; crowd: number };
  /** The sides that start with a reinforcement pool; the rest never have reserves to show. All of them when absent. */
  reserves?: readonly SideId[];
  /** The control-score race (the match status's `scoring`), when the mode scores. */
  scoring?: { target: number; rates: readonly { side: SideId; perSecond: number }[] };
  /** The resolved match outcome, or `null` while the match is still ongoing. */
  result: MatchResult | null;
  /**
   * Whether the opponent has disconnected. When the match has not otherwise
   * resolved, this drives an "opponent left" banner — a lockstep match cannot
   * continue without both peers. A real {@link result} takes precedence.
   */
  disconnected: boolean;
  /**
   * Whether the match is in overtime — the round timer has run out but a mode's
   * overtime grace is holding the buzzer open. Drives the OVERTIME accent; a real
   * {@link result} takes precedence, so it hides the frame the match ends.
   */
  overtime: boolean;
  /** Keep the setup navigation available during play (hidden on the result screen). */
  showMenuButton?: boolean;
  /** Arm the game-over action row (Menu / Play again) once a result is up. */
  showResultButtons?: boolean;
  /** Include "Play again" in the action row (solo only; online is Menu-only). */
  showPlayAgain?: boolean;
  /**
   * The match's tallies for the result screen: seconds played, the local side's
   * dots lost and the other sides' dots killed, and all local dots fielded
   * (including waves and respawns).
   */
  stats?: { seconds: number; lost: number; killed: number; force: number };
  /** Only solo campaign missions receive a star rating. */
  campaign?: boolean;
  /** A next mission follows this one (campaign only); a win then offers it. */
  nextMission?: boolean;
  /** Where the exit goes: the main menu, or the campaign map. */
  exitTo?: 'menu' | 'map';
}

/** A result-screen action. */
export type HudResultAction = 'menu' | 'map' | 'retry' | 'next';

/** The result screen: stars for a campaign win, the match's stats, and its actions in order (the last is the main one). */
export interface HudResultModel {
  /** 1–3 for a campaign win by the share of the force lost, otherwise `null`. */
  stars: number | null;
  /** On a campaign win, the share of the force it lost and what each star needs; `null` otherwise. */
  starNote: string | null;
  stats: { label: string; value: string }[];
  actions: HudResultAction[];
  primary: HudResultAction;
}

/** A capture point's live state for the HUD, with how many living dots of each side stand on it. */
export interface HudPoint {
  id: string;
  owner: SideId | null;
  capturingSide: SideId | null;
  captureProgress: number;
  present: Partial<Record<SideId, number>>;
  /** Visible combatants within eight seconds of normal travel beyond the point. */
  nearby?: Partial<Record<SideId, number>>;
}

/** Project capture points and the living dots of `sides` (the match's sides, not wild animals) into {@link HudPoint}s. */
export function hudPoints<D extends Pick<Dot, 'pos' | 'side' | 'hp'> & Partial<Pick<Dot, 'role' | 'wild'>>>(
  points: readonly { id: string; pos: { x: number; y: number }; radius: number; owner: SideId | null; capturingSide: SideId | null; captureProgress: number }[],
  dots: readonly D[],
  sides: readonly SideId[],
  canSee: (dot: D) => boolean = () => true,
): HudPoint[] {
  return points.map((p) => {
    const present: Partial<Record<SideId, number>> = {};
    const nearby: Partial<Record<SideId, number>> = {};
    for (const d of dots) {
      if (d.hp <= 0 || !sides.includes(d.side) || !canSee(d)) continue;
      const distance = Math.hypot(d.pos.x - p.pos.x, d.pos.y - p.pos.y);
      if (distance <= p.radius) present[d.side] = (present[d.side] ?? 0) + 1;
      // Proximity is a warning, not a prediction of the enemy's route or arrival.
      if (distance <= p.radius + 80 && d.role !== 'civilian' && d.wild !== true) nearby[d.side] = (nearby[d.side] ?? 0) + 1;
    }
    return { id: p.id, owner: p.owner, capturingSide: p.capturingSide, captureProgress: p.captureProgress, present, nearby };
  });
}

/** How urgent a readout is: `warn` once half the margin before a loss is gone, `danger` from 80%. */
export type HudLevel = 'calm' | 'warn' | 'danger';

/** A mission counter as shown: its labelled text and how close it is to losing the match. */
export interface HudCounterModel {
  text: string;
  level: HudLevel;
  /** True when reaching this counter loses the mission, so a folded strip keeps it in view. */
  loses: boolean;
}

/** A counter drawn on the map at the place it is about (there is no objective strip). */
export interface HudMapCounterModel extends HudCounterModel {
  at: DialogueTarget;
}

/** A warning line about a loss that is coming. */
export interface HudAlertModel {
  text: string;
  level: Exclude<HudLevel, 'calm'>;
  /** Good news for the local player (their own side nearing a win), drawn in their colour rather than as a threat. */
  good?: true;
}

/** What the HUD reads from a match definition: its ruleset, its capture clock, and which sides have reserves. */
export function hudRules(def: {
  ruleset?: Ruleset;
  sides: readonly { id: SideId }[];
  tuning: Pick<Tuning, 'captureRate' | 'captureCrowd' | 'reinforcementPool' | 'sideForces' | 'unlimitedReinforcements'>;
}): Pick<HudView, 'ruleset' | 'capture' | 'reserves'> {
  const { tuning } = def;
  return {
    ruleset: def.ruleset,
    capture: { rate: tuning.captureRate, crowd: tuning.captureCrowd ?? Infinity },
    reserves: def.sides.map((s) => s.id).filter((side) => reinforcementPoolFor(tuning, side) > 0),
  };
}

/** A reserve count as the HUD prints it: the number, or `∞` when the side's reinforcements are unlimited. */
export function reserveText(count: number): string {
  return Number.isFinite(count) ? String(count) : '∞';
}

/** One side's readout in the view-model: its count in team color, plus objective tallies
 * (null when zero, so the binder can omit them) and its anchor across the top edge. */
export interface HudSideModel {
  side: SideId;
  color: string;
  /** What {@link count} counts. */
  label: string;
  /** Remaining reinforcement pool (`Infinity` when unlimited), or `null` when the side never has reserves. */
  count: number | null;
  /** Control score, or `null` when the side has none to show. */
  score: number | null;
  /** Flag captures, or `null` when the side has none to show. */
  captures: number | null;
  /** This side's place in the control-score race, when the mode has one (its score then always shows). */
  race: HudRaceSideModel | null;
  /** Where this side sits across the top: first left, last right, any middle centered. */
  align: 'left' | 'center' | 'right';
}

/** One side's progress toward the control-score target. */
export interface HudRaceSideModel {
  /** Score as shown, with thousands separators (`"4,200"`). */
  score: string;
  /** Share of the target reached, 0 to 1. */
  fraction: number;
  /** Current rate (`"+50/s"`), or `null` while the side scores nothing. */
  rate: string | null;
}

/** The control-score race's headline: the target, and who wins first at current rates. */
export interface HudRaceModel {
  /** The target as shown (`"10,000"`). */
  target: string;
  /** The side on course to reach the target first and how long that takes; `null` while no side scores. */
  eta: { side: SideId; color: string; mine: boolean; clock: string } | null;
}

/** The compact attack/defend objective readout: local role, round, and the target to match. */
export interface HudObjectiveModel {
  role: 'attack' | 'defend';
  round: number;
  totalRounds: number;
  setup: boolean;
  /** Target as a whole-percent (bounded goal), or `null`. */
  targetPercent: number | null;
  /** Target as raw points (unbounded goal), or `null`. */
  targetPoints: number | null;
}

/** Which end-of-match banner to show; the kind drives copy and accent color. */
export type HudBannerKind = 'win' | 'lose' | 'draw' | 'disconnect';

/** The end-of-match banner: its kind, headline, and explanatory subtitle. */
export interface HudBannerModel {
  kind: HudBannerKind;
  title: string;
  subtitle: string;
}

/**
 * The presentation-ready HUD state: every string, color, and visibility decision the
 * DOM binder needs, with no layout or DOM knowledge. This is the tested boundary — the
 * binder that applies it is dumb glue. Derived purely from a {@link HudView}.
 */
export interface HudViewModel {
  clock: string;
  /** Null when the match has no buzzer; its placeholder clock stays hidden. */
  clockLabel: string | null;
  sides: HudSideModel[];
  overtime: boolean;
  objective: HudObjectiveModel | null;
  /** The control-score race headline (KOTH / domination), or `null` without one or once resolved. */
  race: HudRaceModel | null;
  /**
   * The objective line: its text and a labelled readout per counter (`"wagons 10 / 10"`,
   * `"road cut in 1:10"`), each with its urgency, and all of them joined in `progress`
   * (`"wagons 10 / 10 · soldiers 3 / 15"`); withdrawn once resolved. A skirmish with
   * capture points reads as taking them.
   */
  mission: { text: string; counters: HudCounterModel[]; progress: string | null } | null;
  /** The current objective's counters, each at its place on the map; capture points show their own owner. */
  mapCounters: HudMapCounterModel[];
  /** Warnings about losses that are coming, most urgent first; empty when none. */
  alerts: HudAlertModel[];
  /** The result screen's content, once the match has resolved. */
  result: HudResultModel | null;
  banner: HudBannerModel | null;
  showMenuButton: boolean;
  showResultActions: boolean;
  showPlayAgain: boolean;
}

/**
 * The banner shown when the opponent disconnects before the match resolves. It is
 * deliberately neutral — a peer-to-peer match has no authority to award the
 * survivor a win, and the simulation never resolved one, so the honest state is
 * "the match ended because the opponent left", not a fabricated victory.
 */
const DISCONNECT_TITLE = 'Opponent left';
const DISCONNECT_SUBTITLE = 'The match has ended.';

/** The fraction of the margin before a loss at which a counter warns, and turns to danger. */
const WARN_AT = 0.5;
const DANGER_AT = 0.8;

/**
 * How few may still be lost before a loss counter's "N more and the mission fails." warning
 * shows (only when the loss is close): the last one of a pool of up to 3,
 * the last two of 4 to 8, the last three of a bigger pool. The warning is amber until the
 * last one, then red; the counter's own colour still turns at {@link WARN_AT} and {@link DANGER_AT}.
 */
function closeAt(target: number): number {
  return target <= 3 ? 1 : target <= 8 ? 2 : 3;
}

/**
 * Seconds on the clock: the time limit, or, for a `hud.clock: 'binding'` mission, the
 * nearest of it and every running timer that an armed loss rule waits on alone.
 */
function bindingTime(view: HudView): number {
  if (view.ruleset?.hud?.clock !== 'binding' || view.timers === undefined) return view.timeRemaining;
  const deadlines = new Set(lossRules(view).flatMap((r) => r.conditions).flatMap((c) => (c.kind === 'roundTimerExpired' ? [c.timerId] : [])));
  let soonest = view.timeRemaining;
  for (const t of view.timers) if (deadlines.has(t.id)) soonest = Math.min(soonest, t.remainingTicks / 60);
  return soonest;
}

/** Whether a trigger's effects lose the match for `local`. */
function losesFor(effects: readonly Effect[], local: SideId): boolean {
  return effects.some((e) => (e.kind === 'declareVictory' && e.side !== local) || (e.kind === 'declareDefeat' && e.side === local));
}

/**
 * The conditions that can each fire a trigger on their own: its one condition, or
 * any branch of an `or` it is made of. A rule that also needs something else (several
 * conditions, an `and`, a `not`) is never read as a countdown to a loss.
 */
function leaves(conditions: readonly Condition[]): Condition[] {
  if (conditions.length !== 1) return [];
  const [only] = conditions;
  return only!.kind === 'or' ? only!.children.flatMap((c) => leaves([c])) : only!.kind === 'and' || only!.kind === 'not' ? [] : [only!];
}

/** The armed rules that lose the match for `local`, as their ids and the conditions that set them off. */
function lossRules(view: HudView): { id: string; conditions: Condition[] }[] {
  const armed = view.armed ?? (() => true);
  return (view.ruleset?.triggers ?? [])
    .filter((t) => losesFor(t.effects, view.localTeam) && armed(t.id))
    .map((t) => ({ id: t.id, conditions: leaves(t.conditions) }));
}

/** Whether reaching a counter's target loses the match, given the conditions of the loss rules. */
function counterLoses(counter: ObjectiveCounter, losses: readonly Condition[]): boolean {
  return losses.some((c) => {
    switch (counter.kind) {
      case 'lost':
        return c.kind === 'lostAtLeast' && c.side === counter.side;
      case 'timer':
        return c.kind === 'roundTimerExpired' && c.timerId === counter.timerId;
      case 'inRegion':
        return c.kind === 'countInRegion' && c.side === counter.side && c.regionId === counter.regionId;
      case 'evacuated':
        return c.kind === 'evacuatedAtLeast' && c.side === counter.side;
      case 'nearEntity':
      case 'pointsOwned':
        return false;
    }
  });
}

/** The authored counters behind the objective on show, matched by its text; `null` when unknown. */
function authoredCounters(ruleset: Ruleset | undefined, mission: NonNullable<HudView['mission']>): (ObjectiveCounter | null)[] | null {
  const shown = (mission.progress === null ? 0 : 1) + (mission.also?.length ?? 0);
  for (const trigger of ruleset?.triggers ?? []) {
    for (const effect of trigger.effects) {
      if (effect.kind !== 'setObjective' || effect.text !== mission.text) continue;
      const counters = [...(effect.counter === undefined ? [] : [effect.counter]), ...(effect.also ?? [])];
      if (counters.length === shown) return counters;
    }
  }
  return null;
}

/** What an unlabelled counter counts, by its kind and whose it is. */
function defaultLabel(counter: ObjectiveCounter, local: SideId, loses: boolean): string | undefined {
  switch (counter.kind) {
    case 'lost':
      return counter.side === local ? 'lost' : 'taken';
    case 'evacuated':
      return 'away';
    case 'pointsOwned':
      return 'taken';
    case 'nearEntity':
      return 'in ring';
    case 'inRegion':
      return 'in place';
    case 'timer':
      return loses ? 'fails' : 'held';
  }
}

/** The urgency of a loss counter, from how much of the margin before its target is used up. */
function lossLevel(p: ObjectiveProgress): HudLevel {
  if (p.target === undefined) return 'calm';
  const used = p.done / Math.max(1, p.target - 1);
  return used >= DANGER_AT ? 'danger' : used >= WARN_AT ? 'warn' : 'calm';
}

/**
 * Count nouns in authored counter labels, in either number. Labels also contain
 * invariant status words ("lost", "through", "away") and modifiers ("rams lost").
 * Inflect known nouns only: stripping an arbitrary trailing s corrupts prose.
 * Extend this vocabulary when authoring a new count noun; event labels on timers
 * are never inflected, since their quantity is seconds, not the event's subject.
 */
const COUNT_NOUNS = [
  ['ram', 'rams'], ['wagon', 'wagons'], ['soldier', 'soldiers'],
  ['hunter', 'hunters'], ['refugee', 'refugees'], ['civilian', 'civilians'],
  ['gate', 'gates'], ['point', 'points'], ['camp', 'camps'],
  ['gaol', 'gaols'], ['cart', 'carts'], ['second', 'seconds'],
  ['breach', 'breaches'], ['hit', 'hits'], ['report', 'reports'],
] as const;

function countedLabel(label: string, count: number): string {
  return label.replace(/\b[a-z]+\b/gi, (word) => {
    const noun = COUNT_NOUNS.find(([one, many]) => one === word.toLowerCase() || many === word.toLowerCase());
    if (noun === undefined) return word;
    const form = noun[count === 1 ? 0 : 1];
    return word[0] === word[0]!.toUpperCase() ? form[0]!.toUpperCase() + form.slice(1) : form;
  });
}

/** Full seconds for both deadline and capture countdown alerts. */
function secondsLeft(count: number): string {
  return `${count} ${countedLabel('seconds', count)}`;
}

// Map labels fit beside small rings. Alerts have room to say what will happen.
const DEADLINE_EVENTS = new Map([
  ['road cut', 'The road closes'], ['gates shut', 'The gates close'],
  ['riders', 'The riders close the pass'], ['line moves on', 'The line moves on'],
  ['armoured train', 'The armoured train arrives'], ['regroup', 'The enemy regroups'],
  ['nightfall', 'Night falls'], ['dark', 'Night falls'], ['line cut', 'The rail line closes'],
  ['trains caught', 'The enemy catches the trains'], ['they dig in', 'The enemy fortifies the outpost'],
]);

function deadlineWarning(label: string, left: number): string {
  const duration = secondsLeft(left);
  if (label === 'clear the road') return `Clear the road within ${duration}.`;
  if (label === 'time' || label === 'fails') return `You have ${duration} left.`;
  return `${DEADLINE_EVENTS.get(label) ?? label} in ${duration}.`;
}

function lossWarning(label: string, left: number): string {
  if (left === 0) return 'The mission failed.';
  switch (label) {
    case 'lost': return `${left} more and the mission fails.`;
    case 'through': return `${left} more ${left === 1 ? 'wagon gets' : 'wagons get'} through and the mission fails.`;
    case 'burned': return `${left} more ${left === 1 ? 'landmark burns' : 'landmarks burn'} and the mission fails.`;
    case 'carted off': return `${left} more ${left === 1 ? 'cartload' : 'cartloads'} taken and the mission fails.`;
    case 'enemy at outpost': return `${left} more ${left === 1 ? 'enemy reaches' : 'enemies reach'} the outpost and the mission fails.`;
    case 'rearguard lost': return `${left} more of your rearguard ${left === 1 ? 'falls' : 'fall'} and the mission fails.`;
    default: return `${left} more ${countedLabel(label, left)} and the mission fails.`;
  }
}

/** A counter's readout, plus the alert it raises when it is close to losing the match. */
function counterModel(p: ObjectiveProgress, counter: ObjectiveCounter | null, view: HudView, losses: readonly Condition[]): { counter: HudCounterModel; alert: HudAlertModel | null } {
  const loses = counter !== null && counterLoses(counter, losses);
  const label = p.label ?? (counter === null ? undefined : defaultLabel(counter, view.localTeam, loses));
  const timer = counter?.kind === 'timer';
  const level = loses ? lossLevel(p) : 'calm';
  const left = Math.max(0, (p.target ?? 0) - p.done);
  // Unbounded evacuation tallies have no required threshold. Show their surviving
  // cohort, including those already away, only when the stats cover that cohort.
  const survivors = p.target === undefined && counter?.kind === 'evacuated' && counter.side === view.localTeam && counter.role === undefined && view.stats !== undefined
    ? Math.max(p.done, view.stats.force - view.stats.lost) : undefined;
  const count = p.target !== undefined ? `${p.done} / ${p.target}` : survivors !== undefined ? `${p.done} / ${survivors} survivors` : `${p.done}`;
  const deadline = (duration: string) => label === 'time' ? `time left ${duration}` : `${label} in ${duration}`;
  let text: string;
  const authoredDeadline = timer && counterLoses(counter, (view.ruleset?.triggers ?? [])
    .filter(t => losesFor(t.effects, view.localTeam))
    .flatMap(t => leaves(t.conditions)));
  if (timer && authoredDeadline) text = deadline(formatShort(left));
  else if (timer) text = `${label} ${formatShort(p.done)} / ${formatShort(p.target ?? 0)}`;
  else text = label === undefined ? count : `${label} ${count}`;
  let alert: HudAlertModel | null = null;
  const close = timer || (p.target !== undefined && left <= closeAt(p.target));
  if (level !== 'calm' && close) {
    alert = timer
      ? { level, text: deadlineWarning(label ?? 'time', left) }
      : { level: left <= 1 ? 'danger' : 'warn', text: lossWarning(label ?? 'lost', left) };
  }
  return { counter: { text, level, loses }, alert };
}

/** `m:ss` for a count of seconds. */
function formatShort(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A point id as a place name: `west-bridge` → `West bridge`. */
function placeName(id: string): string {
  const words = id.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The points whose fall loses the match: each one a `pointOwnedBy` rule names, and,
 * once an enemy holds all but one of the points a `countPointsOwnedBy` rule needs, the
 * points still out of its hands. Also returns a heads-up for that last stand.
 */
function mustHold(view: HudView, losses: readonly Condition[]): { ids: Set<string>; lastStand: HudAlertModel | null } {
  const ids = new Set<string>();
  let lastStand: HudAlertModel | null = null;
  const points = view.points ?? [];
  for (const c of losses) {
    if (c.kind === 'pointOwnedBy' && c.side !== view.localTeam) ids.add(c.pointId);
    if (c.kind !== 'countPointsOwnedBy' || c.side === view.localTeam) continue;
    const held = points.filter((p) => p.owner === c.side).length;
    if (held !== c.atLeast - 1) continue;
    const open = points.filter((p) => p.owner !== c.side);
    for (const p of open) ids.add(p.id);
    if (open.length === 1) lastStand = { level: 'warn', text: 'Defend your base. It’s your last point.' };
  }
  return { ids, lastStand };
}

/**
 * Alerts for capture points whose fall loses the match: a countdown while the enemy alone
 * takes one, a contest warning while defenders hold its clock, and, when the enemy needs
 * only one more point, a standing warning to hold it. The last point standing between a
 * skirmish side and defeat is named its base.
 */
function holdAlerts(view: HudView, losses: readonly Condition[]): HudAlertModel[] {
  const { ids, lastStand } = mustHold(view, losses);
  const alerts: HudAlertModel[] = [];
  for (const p of view.points ?? []) {
    if (!ids.has(p.id)) continue;
    const name = lastStand !== null && ids.size === 1 ? 'Your base' : placeName(p.id);
    const place = name === 'Your base' ? 'your base' : name;
    const defenders = p.present[view.localTeam] ?? 0;
    const enemies = Object.entries(p.present).reduce((n, [side, count]) => side === view.localTeam ? n : n + (count ?? 0), 0);
    const active = p.capturingSide !== null && p.capturingSide !== view.localTeam && p.owner !== p.capturingSide;
    if (active && enemies > 0) {
      const takers = p.present[p.capturingSide!] ?? 0;
      const holders = Object.entries(p.present).reduce((n, [side, count]) => side === p.capturingSide ? n : n + (count ?? 0), 0);
      if (takers === 0) continue;
      if (holders > 0) {
        const progress = Math.round(p.captureProgress * 100);
        const text = lastStand ? `You stopped the capture of ${place} at ${progress}%.` : `The capture of ${place} stopped at ${progress}%.`;
        alerts.push({ level: 'warn', text });
      } else if (view.capture !== undefined) {
        // Rounding error must not push an exact whole second up to the next one.
        const seconds = Math.ceil((1 - p.captureProgress) / (view.capture.rate * Math.min(takers, view.capture.crowd)) - 1e-9);
        alerts.push({ level: 'danger', text: `${name} falls in ${secondsLeft(seconds)}.` });
      }
    } else if (p.owner === view.localTeam && enemies > 0) {
      alerts.push(enemies > defenders
        ? { level: 'danger', text: `Send help to ${place}. It’s ${defenders} against ${enemies}.` }
        : { level: 'warn', text: `Send help. The enemy is attacking ${place}.` });
    } else if (p.owner === view.localTeam && Object.entries(p.nearby ?? {}).some(([side, count]) => side !== view.localTeam && (count ?? 0) > 0)) {
      alerts.push(lastStand ?? { level: 'warn', text: `The enemy is near ${place}. Send help.` });
    }
  }
  if (lastStand !== null && alerts.length === 0) alerts.push(lastStand);
  return alerts;
}

/** The objective line and its alerts: the mission's own, or a skirmish's points to take. */
function missionModel(view: HudView): { mission: HudViewModel['mission']; alerts: HudAlertModel[]; mapCounters: HudMapCounterModel[] } {
  if (view.result !== null) return { mission: null, alerts: [], mapCounters: [] };
  const rules = lossRules(view);
  const losses = rules.flatMap((r) => r.conditions);
  const alerts = holdAlerts(view, losses);
  if (view.mission === undefined) {
    const points = view.points ?? [];
    if (points.length === 0 || view.assault !== undefined) return { mission: null, alerts, mapCounters: [] };
    const yours = points.filter((p) => p.owner === view.localTeam).length;
    return { mission: withProgress('Capture the control points.', [{ text: `You hold ${yours} of ${points.length}.`, level: 'calm', loses: false }]), alerts, mapCounters: [] };
  }
  const shown = [...(view.mission.progress === null ? [] : [view.mission.progress]), ...(view.mission.also ?? [])];
  const authored = authoredCounters(view.ruleset, view.mission);
  const parts = shown.map((p, i) => counterModel(p, authored?.[i] ?? null, view, losses));
  for (const part of parts) if (part.alert !== null) alerts.push(part.alert);
  alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
  const mapCounters = parts.flatMap((p, i): HudMapCounterModel[] => {
    const counter = authored?.[i];
    const barred = counter?.kind === 'timer' && (view.ruleset?.hud?.regionTimerBars ?? []).some(b => b.timerId === counter.timerId);
    const at = counter === null || counter === undefined || barred ? null : placeOf(counter);
    return at === null ? [] : [{ ...p.counter, at }];
  });
  return { mission: withProgress(view.mission.text, parts.map((p) => p.counter)), alerts, mapCounters };
}

/** Where a counter is drawn: its authored place, else its own region or unit; `null` for a capture-point count. */
function placeOf(counter: ObjectiveCounter): DialogueTarget | null {
  if (counter.at !== undefined) return counter.at;
  if (counter.kind === 'inRegion') return { regionId: counter.regionId };
  if (counter.kind === 'nearEntity') return { entityId: counter.entityId };
  return null;
}

/** An objective line, with its counters also joined into one `progress` string (`null` when none). */
function withProgress(text: string, counters: HudCounterModel[]): NonNullable<HudViewModel['mission']> {
  return { text, counters, progress: counters.length === 0 ? null : counters.map((c) => c.text).join(' · ') };
}

/** Most of the force a win may lose for three stars, and for two. */
const THREE_STARS = 0.1;
const TWO_STARS = 0.4;
const percent = (share: number): string => `${Math.round(share * 100)}%`;
/** What each star needs, as the briefing states it before a mission. */
const STAR_THRESHOLDS = `Earn 3 stars for losses up to ${percent(THREE_STARS)} or 2 stars for losses up to ${percent(TWO_STARS)}.`;
export const STAR_RULE = `Every win earns at least 1 star. ${STAR_THRESHOLDS}`;

/** The result screen for a resolved match, or `null` while it runs. */
function resultModel(view: HudView): HudResultModel | null {
  if (view.result === null) return null;
  const won = view.result.winner === view.localTeam;
  const s = view.stats;
  let stars: number | null = null;
  let starNote: string | null = null;
  if (view.campaign && won && s !== undefined) {
    const share = s.lost / Math.max(1, s.force);
    stars = share <= THREE_STARS ? 3 : share <= TWO_STARS ? 2 : 1;
    starNote = `You lost ${percent(share)} of your troops. ${STAR_THRESHOLDS}`;
  }
  const stats = s === undefined ? [] : [
    { label: 'Time', value: formatShort(s.seconds) },
    { label: 'Your losses', value: String(s.lost) },
    { label: 'Enemy losses', value: String(s.killed) },
  ];
  const exit: HudResultAction = view.exitTo === 'map' ? 'map' : 'menu';
  const actions: HudResultAction[] = [exit];
  if (view.showPlayAgain === true) actions.push('retry');
  if (won && view.nextMission === true) actions.push('next');
  return { stars, starNote, stats, actions, primary: actions[actions.length - 1]! };
}

/**
 * Format a seconds count as `mm:ss`. Negative or overflowing values clamp to
 * `00:00`, a fractional value floors to whole seconds, and a non-finite value
 * (an `Infinity` time limit — no buzzer) renders as `--:--`.
 */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds)) return '--:--';
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** The banner headline, from the local player's perspective. */
function outcomeTitle(result: MatchResult, localTeam: SideId): string {
  if (result.winner === null) return 'Draw';
  return result.winner === localTeam ? 'You win' : 'You lose';
}

/**
 * A human-readable line explaining how the match ended. `reason` is an open string
 * (a built-in reason, or a ruleset trigger's id): an authored `outcomes` line wins,
 * then the built-in reasons, and anything else falls back to a generic line.
 */
function outcomeSubtitle({ reason, winner }: MatchResult, view: HudView): string {
  const { outcomes, localTeam, ruleset, scoring, assault } = view;
  if (outcomes !== undefined && Object.hasOwn(outcomes, reason)) return outcomes[reason]!;
  const flags = ruleset?.triggers.flatMap(t => t.conditions).find(c => c.kind === 'sideFlagCaptures');
  const team = winner === localTeam ? 'You' : 'The enemy';
  switch (reason) {
    case 'capture':
      return `${team} captured every point.`;
    case 'groundOut':
      return `${winner === null ? 'Both sides' : winner === localTeam ? 'The enemy' : 'You'} ran out of troops and reserves.`;
    case 'buzzer':
      if (winner === null) return 'The teams tied when time ran out.';
      if (scoring) return `Time ran out. ${team} had the higher score.`;
      if (flags) return `Time ran out. ${team} captured more flags.`;
      return `Time ran out. ${team} led after counting partial captures.`;
    case 'assault-comparison': {
      if (winner === null) return 'Both sides made the same progress in the same time.';
      const [first, second] = assault?.results ?? [];
      if (first && second && first.progress === second.progress) return `${team} made the same progress faster.`;
      return assault?.targetGoal != null ? `${team} pushed the cart farther.` : `${team} captured more points.`;
    }
    default:
      if (winner !== null && reason === `win-${winner}`) {
        if (scoring) return `${team} reached ${grouped(scoring.target)} points first.`;
        if (flags) return `${team} captured ${flags.atLeast} flags first.`;
      }
      return 'Match complete';
  }
}

/** The alignment for side `i` of `n`: first left, last right, any middle centered. */
function sideAlign(i: number, n: number): 'left' | 'center' | 'right' {
  if (n <= 1 || i === 0) return 'left';
  if (i === n - 1) return 'right';
  return 'center';
}

/** Resolve the compact objective readout from an assault snapshot, or `null` if there is none. */
function objectiveModel(view: HudView): HudObjectiveModel | null {
  const a = view.assault;
  if (a === undefined) return null;
  let targetPercent: number | null = null;
  let targetPoints: number | null = null;
  if (a.targetProgress !== null) {
    if (a.targetGoal !== null && a.targetGoal > 0) {
      targetPercent = Math.round(Math.max(0, Math.min(1, a.targetProgress / a.targetGoal)) * 100);
    } else {
      targetPoints = a.targetProgress;
    }
  }
  return {
    role: a.attacker === view.localTeam ? 'attack' : 'defend',
    round: a.round,
    totalRounds: a.totalRounds,
    setup: a.setup,
    targetPercent,
    targetPoints,
  };
}

/** Score shares at which the race warns that a side is close to winning. */
const RACE_WARN = 0.8;
const RACE_DANGER = 0.9;

const grouped = (n: number): string => Math.floor(n).toLocaleString('en-US');

/** Each side's race readout, keyed by side; empty without a scoring rule. */
function raceSides(view: HudView): Map<SideId, HudRaceSideModel> {
  const out = new Map<SideId, HudRaceSideModel>();
  const scoring = view.scoring;
  if (scoring === undefined || scoring.target <= 0) return out;
  for (const s of view.sides) {
    const perSecond = scoring.rates.find((r) => r.side === s.side)?.perSecond ?? 0;
    const rounded = Math.round(perSecond * 10) / 10;
    out.set(s.side, {
      score: grouped(s.score),
      fraction: Math.max(0, Math.min(1, s.score / scoring.target)),
      rate: rounded > 0 ? `+${rounded}/s` : null,
    });
  }
  return out;
}

/** The race headline and its near-win warnings: who wins first at current rates, and any side past 80% / 90%. */
function raceModel(view: HudView): { race: HudRaceModel | null; alerts: HudAlertModel[] } {
  const scoring = view.scoring;
  if (scoring === undefined || scoring.target <= 0 || view.result !== null) return { race: null, alerts: [] };
  let eta: HudRaceModel['eta'] = null;
  let best = Infinity;
  for (const s of view.sides) {
    const rate = scoring.rates.find((r) => r.side === s.side)?.perSecond ?? 0;
    if (rate <= 0) continue;
    const seconds = Math.max(0, scoring.target - s.score) / rate;
    if (seconds > view.timeRemaining) continue;
    if (seconds < best) {
      best = seconds;
      eta = { side: s.side, color: s.color, mine: s.side === view.localTeam, clock: formatShort(Math.ceil(seconds)) };
    }
  }
  const alerts: HudAlertModel[] = [];
  for (const s of view.sides) {
    const share = s.score / scoring.target;
    if (share < RACE_WARN) continue;
    const mine = s.side === view.localTeam;
    const left = Math.max(0, scoring.target - s.score);
    const text = eta?.side === s.side
      ? `At this rate, ${mine ? 'you win' : 'the enemy wins'} in ${eta.clock}.`
      : `${mine ? 'You need' : 'The enemy needs'} ${grouped(left)} more ${left === 1 ? 'point' : 'points'}.`;
    alerts.push({ level: share >= RACE_DANGER ? 'danger' : 'warn', ...(mine ? { good: true } : {}), text });
  }
  return { race: { target: grouped(scoring.target), eta }, alerts };
}

/**
 * Turn a read-only {@link HudView} into presentation-ready data: the clock string,
 * per-side readouts (score/captures nulled when zero), the overtime flag, the compact
 * objective, the end-of-match banner, and each control's visibility. A resolved result
 * withdraws the in-play controls and overtime and takes precedence over a disconnect.
 * Pure and side-count agnostic.
 */
export function hudViewModel(view: HudView): HudViewModel {
  const resolved = view.result !== null;
  const n = view.sides.length;
  // The local player's own side reads first (top-left), as it does in a solo match.
  const ordered = [...view.sides.filter((s) => s.side === view.localTeam), ...view.sides.filter((s) => s.side !== view.localTeam)];
  const races = raceSides(view);
  const sides: HudSideModel[] = ordered.map((s, i) => ({
    side: s.side,
    color: s.color,
    label: s.side === view.localTeam ? 'Your reserves' : 'Enemy reserves',
    count: view.reserves === undefined || view.reserves.includes(s.side) ? s.pool : null,
    score: s.score > 0 ? s.score : null,
    captures: s.captures > 0 ? s.captures : null,
    race: races.get(s.side) ?? null,
    align: sideAlign(i, n),
  }));

  let banner: HudBannerModel | null = null;
  if (view.result !== null) {
    const kind: HudBannerKind =
      view.result.winner === null ? 'draw' : view.result.winner === view.localTeam ? 'win' : 'lose';
    banner = { kind, title: outcomeTitle(view.result, view.localTeam), subtitle: outcomeSubtitle(view.result, view) };
  } else if (view.disconnected) {
    banner = { kind: 'disconnect', title: DISCONNECT_TITLE, subtitle: DISCONNECT_SUBTITLE };
  }

  // Any banner (result or disconnect) is a full-screen scrim, so the top-bar
  // controls beneath it are withdrawn and the banner carries its own exit: the
  // armed Menu/Play-again row on a result, or an immediate Menu on a disconnect
  // (which otherwise has no way off the battlefield).
  const bannerUp = banner !== null;
  return {
    clock: formatClock(bindingTime(view)),
    clockLabel: Number.isFinite(bindingTime(view)) ? 'Time left' : null,
    sides,
    overtime: view.overtime && !resolved,
    objective: objectiveModel(view),
    ...withRace(missionModel(view), raceModel(view)),
    result: resultModel(view),
    banner,
    showMenuButton: view.showMenuButton === true && !bannerUp,
    showResultActions: bannerUp && (resolved ? view.showResultButtons === true : view.disconnected),
    showPlayAgain: resolved && view.showPlayAgain === true,
  };
}

/** The objective line with the race's warnings ahead of its own, enemy threats first. */
function withRace<M extends { alerts: HudAlertModel[] }>(mission: M, race: { race: HudRaceModel | null; alerts: HudAlertModel[] }): M & { race: HudRaceModel | null } {
  const threats = race.alerts.filter((a) => a.good !== true);
  const good = race.alerts.filter((a) => a.good === true);
  return { ...mission, race: race.race, alerts: [...threats, ...mission.alerts, ...good] };
}
