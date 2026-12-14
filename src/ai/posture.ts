/**
 * The posture brain — the strategic layer that decides *whether* to commit force, not
 * just where. The AI is always in one of two postures:
 *
 *   - `rally`  — every dot masses at the **anchor** (the owned point adjacent to the
 *                front; under the sequential lock it is the only owned point the enemy
 *                can take, so rallying there is also defending it) and heals.
 *   - `strike` — a **wave** with a roster frozen at launch drives on the front; every
 *                other dot, including each fresh respawn, stays on the rally.
 *
 * Transitions are gated on an honest force read. `rally → strike` needs the wave's
 * gathered strength to beat the **opposition** — foe on the objective, foe in the way,
 * and foe in contact with the anchor itself, which a wave leaving the point must fight
 * through — by the tier's `attackMargin`; a garrison sized to the
 * threat beside or behind the anchor stays home (foes ahead of it are only the wave's
 * opposition; foes in contact with the anchor are both), and a wave of fewer than
 * {@link MIN_WAVE} dots goes only as the whole living force. `strike → rally` fires when the wave falls under the tier's lower
 * `retreatMargin` (a Schmitt band), when the anchor is about to fall and the wave is
 * not winning on the objective, or when the front moves (the wave took the point or
 * the anchor fell). A dwell (`minCommit`) stops flip-flopping.
 *
 * Both margins are scaled by the **campaign ratio** — the foe's living strength plus
 * reserves over mine, clamped to [{@link CAMPAIGN_MIN}, {@link CAMPAIGN_MAX}] — so a
 * reserve lead presses at a local disadvantage and a deficit demands a local edge. The
 * retreat margin scales only downward, so the band never inverts. Trailing on the
 * buzzer metric lowers the launch bar further; trailing into the last seconds drops
 * every margin to zero.
 *
 * The rally squad closes on a foe standing inside its anchor's arena the way a wave
 * closes on the objective's defenders, so an intruder sharing the point is engaged
 * rather than frozen against.
 *
 * Beneath the posture, every dot is also subject to **rotation**: one at or below the
 * tier's `rotateBelow` health with a foe in reach leaves its squad for the **recover**
 * point — a spot behind the fighting line, along the lane toward the AI's base, clear
 * of every foe — and rejoins once healed to {@link REJOIN_HP}. The point is held
 * until a foe closes on it or the line falls back past it, so the wounded are not
 * marched about as the line sways. A recovering dot keeps its place on the strike
 * roster but never launches, garrisons, or counts as the wave's position; a wave
 * with nobody left fighting is over.
 *
 * The invariant this buys: no dot ever walks alone into a massed enemy, because the only
 * way onto the front is inside a wave that was judged able to win — and no dot fights
 * on to its death when it could heal for free instead. Pure and deterministic
 * (id-sorted rosters, distance-then-id garrison choice).
 */

import type { SideId } from '../core/matchdef';
import type { Objective, ObjectiveVerb } from '../core/objective';
import { distanceSq } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { BoardView, DotView, PointView } from './view';
import type { TierParams } from './difficulty';
import type { Goal, Squad } from './goals';
import { FLANK_MIN_APPROACH_RADII, HAMMER_ROLE, PIN_ROLE } from './squads';
import {
  anchorFor,
  buzzerMetric,
  campaignRatio,
  centroid,
  closestFoe,
  foeWithin,
  frontFor,
  gatheredOf,
  livingOf,
  oppositionFor,
  otherTeam,
  recoverPoint,
  retreatDir,
  SAFE_RADIUS,
  strength,
  threatBeside,
} from './perception';

export type Posture = 'rally' | 'strike';

/** The brain's persistent memory between cycles. */
export interface PostureState {
  posture: Posture;
  /** The wave's roster, frozen at launch (ascending ids); empty while rallying. */
  strikeIds: readonly number[];
  /** The front the wave launched at; a moved front ends the strike. */
  strikeFront: number;
  /** Match time of the last posture change, for the dwell. */
  since: number;
  /** The wounded pulled out to heal (ascending ids); each rejoins its squad at {@link REJOIN_HP}. */
  recoveringIds: readonly number[];
  /** Where the wounded gather, held until a foe closes on it; `null` while nobody is recovering. */
  recoverAt: Vec2 | null;
  /**
   * Whether the wave launched as a pincer (decided once, at launch, so it does not flip
   * as the opposition count wobbles): its roster alternates pin and hammer by position.
   */
  pincer: boolean;
}

export const INITIAL_POSTURE: PostureState = {
  posture: 'rally',
  strikeIds: [],
  strikeFront: -1,
  since: -Infinity,
  recoveringIds: [],
  recoverAt: null,
  pincer: false,
};

/** The reads behind this cycle's decision, surfaced on the trace. */
export interface CycleReads {
  front: number;
  anchor: number;
  posture: Posture;
  /** Fighting (not recovering) dots on the strike roster. */
  strike: number;
  /** Strength of the wave in play: the launchable wave while rallying, the strike while striking. */
  wave: number;
  /** The foe strength that wave must beat (while rallying, including any foe in contact with the anchor). */
  opposition: number;
  /** Foe strength bearing on the anchor from inside, beside, or behind it (foes ahead are opposition only). */
  anchorThreat: number;
  /** The campaign ratio (the foe's living strength plus reserves over mine), clamped to the band that scales the margins. */
  campaign: number;
  /** Trailing on the buzzer metric. */
  behind: boolean;
  /** Wounded dots pulled out and healing. */
  recovering: number;
}

export interface CyclePlan {
  state: PostureState;
  goals: Goal[];
  squads: Squad[];
  reads: CycleReads;
}

/** A recovering dot rejoins its squad at this health — above every tier's `rotateBelow`, so it never flickers. */
export const REJOIN_HP = 6;
/** A wounded dot with a foe within this distance is pulled out: a holder's lunge reach plus one step. */
const IN_REACH = 6;
/** Margin past the anchor's rim within which a dot counts as gathered (covers the converge slot disc). */
const GATHER_MARGIN = 6;
/** With this many times the launch bar available, the wave goes without waiting to gather. */
const OVERWHELM = 3;
/** Launch-margin multiplier while trailing on the buzzer metric. */
const BEHIND_FACTOR = 0.8;
/** Trailing with this much time left, every margin drops to zero (all-in). */
const DESPERATION_SECONDS = 90;
/** The campaign ratio is clamped to this band before it scales the margins. */
const CAMPAIGN_MIN = 0.5;
const CAMPAIGN_MAX = 1.5;
/** A wave smaller than this launches only when it is the whole living force. */
const MIN_WAVE = 3;
/**
 * How much a wave must outweigh its opposition before a flanking tier splits it into a
 * pincer: each half has to hold on its own until the other lands, so a wave only a
 * little stronger than the defenders stays one body rather than be beaten in detail.
 */
const PINCER_EDGE = 1.5;
/** Foes within this distance of the wave's centre — or of the anchor's rim, at launch — count in full against it. */
const ENGAGE_RADIUS = 12;
/**
 * A wave converges this far short of the foe it closes on, on its own side: the front
 * column lands in contact while the formation abuts the foe's mass instead of
 * interleaving with it — a pit no wounded dot can walk out of.
 */
const ABUT = 4;
/** Within this many objective radii the wave aims at the foe it will meet rather than the point centre. */
const CLOSING_RADII = 2;
/** A wave is not recalled for less than two dots' worth of threat on an unguarded anchor. */
const RECALL_FLOOR = 14;
/** Less than one dot's worth of threat on the anchor keeps no garrison home. */
const GARRISON_FLOOR = 7;
/** A small floor so an empty objective still yields a finite ratio. */
const EPS = 1;

/**
 * Plan one decision cycle: advance the posture and staff the goals. When `objectives`
 * is supplied (the mode's objective list), the front to press and the anchor to hold
 * come from it — the top-priority `take` and `hold` — instead of the linear-lane
 * `frontFor`/`anchorFor`; with no objectives the legacy lane reads are used unchanged,
 * so every mode-less caller behaves byte-for-byte as before.
 */
export function planCycle(
  view: BoardView,
  me: SideId,
  prev: PostureState,
  params: TierParams,
  objectives?: readonly Objective[],
  skirmish = false,
): CyclePlan {
  const foe = otherTeam(me);
  const points = view.capturePoints;
  const mine = livingOf(view.dots, me).sort((a, b) => a.id - b.id);
  const front = objectives === undefined ? frontFor(points, me) : objectiveFront(points, objectives);
  const behind = buzzerMetric(points, me) < 0;
  // The campaign balance, clamped to the band that scales the margins.
  const campaign = clamp(campaignRatio(view, me), CAMPAIGN_MIN, CAMPAIGN_MAX);

  if (front < 0 || mine.length === 0) {
    return {
      state: rallyReset(prev),
      goals: [],
      squads: [],
      reads: {
        front,
        anchor: -1,
        posture: 'rally',
        strike: 0,
        wave: 0,
        opposition: 0,
        anchorThreat: 0,
        campaign,
        behind,
        recovering: 0,
      },
    };
  }

  // Rotation: a hurt dot in a foe's reach leaves to heal; a healed one rejoins its squad.
  const back = retreatDir(points, view.courseAttacker === undefined ? me : view.courseAttacker === me ? 'A' : 'B');
  const wasRecovering = new Set(prev.recoveringIds);
  const recovering = skirmish
    ? rotateUnderCover(mine, view.dots, foe, prev, params.rotateBelow)
    : mine.filter((d) =>
      wasRecovering.has(d.id) ? d.hp < REJOIN_HP : d.hp <= params.rotateBelow && foeWithin(view.dots, foe, d.pos, IN_REACH),
    );
  const recoveringSet = new Set(recovering.map((d) => d.id));
  const fighting = mine.filter((d) => !recoveringSet.has(d.id));
  let recoverAt = recovering.length === 0 ? null : prev.recoverAt;
  if (recovering.length > 0) {
    const engaged = fighting.filter((d) => foeWithin(view.dots, foe, d.pos, IN_REACH));
    const line = centroid(engaged.length > 0 ? engaged : fighting.length > 0 ? fighting : recovering);
    // The held point goes stale when a foe closes on it or the line has fallen back past it.
    const stale =
      recoverAt === null ||
      foeWithin(view.dots, foe, recoverAt, SAFE_RADIUS) ||
      (recoverAt.x - line.x) * back.x + (recoverAt.y - line.y) * back.y < 0;
    if (stale) recoverAt = recoverPoint(view.dots, foe, line, back);
  }

  const anchorIndex = objectives === undefined ? anchorFor(points, me, front) : objectiveAnchor(points, objectives, front, skirmish);
  const anchor = points[anchorIndex]!;
  const objective = points[front]!;
  const remaining = view.timeLimit - view.elapsed;
  const desperate = behind && remaining <= DESPERATION_SECONDS;
  // The tier's bar at this point of the match: lowered while trailing, zero when desperate.
  const localMargin = desperate ? 0 : params.attackMargin * (behind ? BEHIND_FACTOR : 1);
  // A reserve lead relaxes both margins together; a deficit raises only the launch bar, so the band never inverts.
  // Unused enemy reserves must not veto a locally sound skirmish attack forever.
  const margin = localMargin * (skirmish ? Math.min(1, campaign) : campaign);
  const retreat = desperate ? 0 : params.retreatMargin * Math.min(1, campaign);
  // Foes past the anchor's rim toward the objective are the wave's opposition, never anchor threat — in
  // either posture, or the same blob would both size the garrison and recall the wave sent to meet it.
  // The rest bear on the anchor with a fade that ends at the objective's rim; those in contact with the
  // anchor are also the launch read's opposition below, since the wave would have to fight through them.
  const reach = Math.sqrt(distanceSq(anchor.pos, objective.pos)) - objective.radius;
  const anchorThreat = threatBeside(view.dots, foe, anchor, objective.pos, reach);

  let state = prev;
  let wave = 0;
  let opposition = 0;
  let attackTarget = objective.pos;

  if (state.posture === 'strike') {
    const roster = new Set(state.strikeIds);
    const strike = mine.filter((d) => roster.has(d.id));
    // The wave is where its fighting members are; the recovering ones are behind it.
    const onWave = strike.filter((d) => !recoveringSet.has(d.id));
    if (front !== state.strikeFront || onWave.length === 0) {
      // The wave took the point, the anchor fell, or nobody is left fighting: regroup, no dwell.
      state = rallyReset(state);
    } else {
      const S = strength(strike);
      const c = centroid(onWave);
      // Read from the wave itself (no skip, plus whoever is already on it). The launch read
      // counted the foes in contact with the anchor as well, so the two reads agree at launch.
      const L = oppositionFor(view.dots, foe, c, 0, objective, ENGAGE_RADIUS);
      const garrison = strength(mine.filter((d) => !roster.has(d.id)));
      const dwellOk = view.elapsed - state.since >= params.minCommit;
      const onObjective = distanceSq(c, objective.pos) <= objective.radius * objective.radius;
      const winning = onObjective && S >= L;
      const losing = S < retreat * L;
      const anchorFalling = anchorThreat > Math.max(garrison, RECALL_FLOOR) && !winning;
      if (dwellOk && (losing || anchorFalling)) {
        state = { ...rallyReset(state), since: view.elapsed };
      } else {
        wave = S;
        opposition = L;
        attackTarget = closingTarget(view.dots, foe, c, objective, back);
      }
    }
  }

  if (state.posture === 'rally') {
    // What a wave leaving the anchor fights: the objective, the corridor, and every foe within engage
    // range of the anchor's rim — a blob standing on or beside the point meets the wave before it is
    // clear of its own arena, whatever garrison is left behind to hold it.
    opposition = oppositionFor(view.dots, foe, anchor.pos, anchor.radius, objective, anchor.radius + ENGAGE_RADIUS);
    const byDistance = [...fighting].sort(
      (a, b) => distanceSq(a.pos, anchor.pos) - distanceSq(b.pos, anchor.pos) || a.id - b.id,
    );
    // The garrison: the dots nearest the anchor, enough to match the threat bearing on it.
    const garrisonIds = new Set<number>();
    let garrison = 0;
    if (anchorThreat >= GARRISON_FLOOR) {
      for (const d of byDistance) {
        if (garrison >= anchorThreat) break;
        garrisonIds.add(d.id);
        garrison += d.hp;
      }
    }
    const gathered = gatheredOf(byDistance, anchor.pos, anchor.radius + GATHER_MARGIN);
    const available = strength(fighting) - garrison;
    // Gathering discipline is local: the campaign balance decides whether to fight, not whether to wait for stragglers.
    const overwhelming = available >= OVERWHELM * localMargin * opposition;
    const waveDots = (overwhelming ? byDistance : gathered).filter((d) => !garrisonIds.has(d.id));
    wave = strength(waveDots);
    // A token wave never goes: fewer than MIN_WAVE dots launch only as the whole living force (nobody healing, nobody behind).
    const enough = waveDots.length >= MIN_WAVE || waveDots.length === mine.length;
    const dwellOk = opposition === 0 || view.elapsed - state.since >= params.minCommit;
    if (waveDots.length > 0 && enough && dwellOk && wave >= margin * opposition) {
      const farOut = distanceSq(centroid(waveDots), objective.pos) > (objective.radius * FLANK_MIN_APPROACH_RADII) ** 2;
      state = {
        ...state,
        posture: 'strike',
        strikeIds: waveDots.map((d) => d.id).sort((a, b) => a - b),
        strikeFront: front,
        since: view.elapsed,
        pincer: params.flank && farOut && waveDots.length >= 2 * MIN_WAVE && wave >= PINCER_EDGE * opposition,
      };
    }
  }

  const roster = new Set(state.strikeIds);
  const strikeIds = fighting.filter((d) => roster.has(d.id)).map((d) => d.id);
  const rallyFighting = fighting.filter((d) => !roster.has(d.id));
  const rallyIds = rallyFighting.map((d) => d.id);
  const rallyStrength = strength(mine.filter((d) => !roster.has(d.id)));
  // The rally stands where its gathered members are; respawns still walking in do not pull its target about.
  const rallyHome = gatheredOf(rallyFighting, anchor.pos, anchor.radius + GATHER_MARGIN);
  const rallyBody = rallyHome.length > 0 ? rallyHome : rallyFighting;
  const rallyTarget = rallyBody.length > 0 ? holdingTarget(view.dots, foe, centroid(rallyBody), anchor, back) : anchor.pos;

  const attack: Goal = {
    kind: 'attack',
    pointIndex: front,
    target: { x: attackTarget.x, y: attackTarget.y },
    score: state.posture === 'strike' ? 1 : clamp01(wave / (margin * opposition + EPS)),
  };
  const rally: Goal = {
    kind: 'rally',
    pointIndex: anchorIndex,
    target: { x: rallyTarget.x, y: rallyTarget.y },
    score: clamp01(anchorThreat / (rallyStrength + EPS)),
  };
  const goals: Goal[] = [attack, rally];
  const squads: Squad[] = [];
  const strikeDots = fighting.filter((d) => roster.has(d.id));
  const approaching =
    attackTarget.x === objective.pos.x && attackTarget.y === objective.pos.y && strikeDots.length > 0 &&
    distanceSq(centroid(strikeDots), objective.pos) > (objective.radius * FLANK_MIN_APPROACH_RADII) ** 2;
  if (state.pincer && approaching) {
    // A pincer: alternate dots of the frozen roster pin head-on and swing round the
    // flank, so both halves come from the whole wave, a fallen dot never moves another
    // to the other half, and the swing's longer road lands it second. Once the wave is
    // closing on the objective the halves join again.
    const hammerIds = new Set(state.strikeIds.filter((_, k) => k % 2 === 1));
    const pin: Goal = { ...attack, role: PIN_ROLE };
    const hammer: Goal = { ...attack, role: HAMMER_ROLE };
    goals.splice(goals.indexOf(attack), 1, pin, hammer);
    const pinIds = strikeIds.filter((id) => !hammerIds.has(id));
    const swingIds = strikeIds.filter((id) => hammerIds.has(id));
    if (pinIds.length > 0) squads.push({ goal: pin, dotIds: pinIds });
    if (swingIds.length > 0) squads.push({ goal: hammer, dotIds: swingIds });
  } else if (strikeIds.length > 0) squads.push({ goal: attack, dotIds: strikeIds });
  if (rallyIds.length > 0) squads.push({ goal: rally, dotIds: rallyIds });
  if (recovering.length > 0 && recoverAt !== null) {
    const recover: Goal = {
      kind: 'recover',
      pointIndex: -1,
      target: { x: recoverAt.x, y: recoverAt.y },
      score: clamp01(strength(recovering) / (REJOIN_HP * recovering.length)),
    };
    goals.push(recover);
    squads.push({ goal: recover, dotIds: recovering.map((d) => d.id) });
  }

  return {
    state: { ...state, recoveringIds: recovering.map((d) => d.id), recoverAt },
    goals,
    squads,
    reads: {
      front,
      anchor: anchorIndex,
      posture: state.posture,
      strike: strikeIds.length,
      wave,
      opposition,
      anchorThreat,
      campaign,
      behind,
      recovering: recovering.length,
    },
  };
}

/**
 * Where a wave whose fighting members centre on `c` converges. Far out it heads for the
 * point centre, so the approach (and any flank swing) is not re-aimed every cycle. Once
 * within {@link CLOSING_RADII} of the objective or with a foe in engage range it aims
 * {@link ABUT} short of the nearest foe it will meet, on its own side of that foe; on the
 * objective itself only foes inside the arena count, so the last defenders holding a
 * contested point are swept off it instead of left idling beside the wave. With no such
 * foe the wave stands on the point centre.
 */
function closingTarget(dots: readonly DotView[], foe: SideId, c: Vec2, objective: PointView, fallbackDir: Vec2): Vec2 {
  const dSq = distanceSq(c, objective.pos);
  const onObjective = dSq <= objective.radius * objective.radius;
  const closing = dSq <= (CLOSING_RADII * objective.radius) ** 2 || foeWithin(dots, foe, c, ENGAGE_RADIUS);
  if (!closing) return objective.pos;
  const target = closestFoe(dots, foe, c, objective, onObjective ? 0 : ENGAGE_RADIUS);
  return target === null ? objective.pos : abutPoint(c, target, fallbackDir);
}

/**
 * Where the rally squad centred on `c` converges: {@link ABUT} short of the nearest foe
 * standing inside the anchor's arena, on the squad's own side of it, so an intruder is
 * met by the front column instead of shared with; with no intruder, the anchor centre.
 * Foes outside the arena are not chased — a squad on its way home past them keeps going.
 */
function holdingTarget(dots: readonly DotView[], foe: SideId, c: Vec2, anchor: PointView, fallbackDir: Vec2): Vec2 {
  const target = closestFoe(dots, foe, c, anchor, 0);
  return target === null ? anchor.pos : abutPoint(c, target, fallbackDir);
}

/** The spot {@link ABUT} short of `target` along the line back toward `c` (or `fallbackDir` when they coincide). */
function abutPoint(c: Vec2, target: Vec2, fallbackDir: Vec2): Vec2 {
  const dx = c.x - target.x;
  const dy = c.y - target.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  const ux = len > 0 ? dx / len : fallbackDir.x;
  const uy = len > 0 ? dy / len : fallbackDir.y;
  return { x: target.x + ux * ABUT, y: target.y + uy * ABUT };
}

/**
 * The highest-priority objective of `verb` (ties broken by ascending `targetId`, so the
 * choice is deterministic and stable across cycles), or `undefined` when there is none.
 */
function topObjective(objectives: readonly Objective[], verb: ObjectiveVerb): Objective | undefined {
  let best: Objective | undefined;
  for (const o of objectives) {
    if (o.verb !== verb) continue;
    if (
      best === undefined ||
      o.priority > best.priority ||
      (o.priority === best.priority && o.targetId < best.targetId)
    ) {
      best = o;
    }
  }
  return best;
}

/** The point index the target id names, or `-1` when no point matches. */
function pointIndexOf(points: readonly PointView[], targetId: string): number {
  return points.findIndex((p) => p.id === targetId);
}

/**
 * The front to press from the objective list: the top-priority `take`. When there is no
 * `take` (the side already owns every objective it can), the top-priority `hold` becomes
 * the front, so a KOTH side that owns the hill masses onto it rather than idling. An
 * objective naming a non-capture-point target (a future flag/payload verb) resolves to no
 * index and is skipped, so the front never dereferences a missing point.
 */
function objectiveFront(points: readonly PointView[], objectives: readonly Objective[]): number {
  const take = topObjective(objectives, 'take');
  if (take !== undefined) {
    const idx = pointIndexOf(points, take.targetId);
    if (idx >= 0) return idx;
  }
  const hold = topObjective(objectives, 'hold');
  if (hold !== undefined) {
    const idx = pointIndexOf(points, hold.targetId);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * The anchor to hold from the objective list: the top-priority `hold` that names a real
 * capture point, else the front (which the caller has already confirmed is `>= 0`).
 */
function objectiveAnchor(points: readonly PointView[], objectives: readonly Objective[], front: number, forward = false): number {
  const hold = forward ? objectives.filter(o => o.verb === 'hold' && pointIndexOf(points, o.targetId) >= 0).sort((a, b) =>
    b.priority - a.priority ||
    distanceSq(points[pointIndexOf(points, a.targetId)]!.pos, points[front]!.pos) -
      distanceSq(points[pointIndexOf(points, b.targetId)]!.pos, points[front]!.pos) ||
    (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0),
  )[0] : topObjective(objectives, 'hold');
  if (hold !== undefined) {
    const idx = pointIndexOf(points, hold.targetId);
    if (idx >= 0) return idx;
  }
  return front;
}

/** Rotate the weakest first under cover of at least half the army and half its active wave. */
function rotateUnderCover(mine: readonly DotView[], dots: readonly DotView[], foe: SideId, prev: PostureState, below: number): DotView[] {
  const previous = new Set(prev.recoveringIds);
  const wave = new Set(prev.strikeIds);
  const recovering = mine.filter(d => previous.has(d.id) && d.hp < REJOIN_HP);
  const limit = Math.floor(mine.length / 2);
  const waveLimit = Math.floor(mine.filter(d => wave.has(d.id)).length / 2);
  let waveRecovering = recovering.filter(d => wave.has(d.id)).length;
  const candidates = mine.filter(d => !previous.has(d.id) && d.hp <= below && foeWithin(dots, foe, d.pos, IN_REACH))
    .sort((a, b) => a.hp - b.hp || a.id - b.id);
  for (const d of candidates) {
    if (recovering.length >= limit) break;
    if (wave.has(d.id) && waveRecovering >= waveLimit) continue;
    recovering.push(d);
    if (wave.has(d.id)) waveRecovering++;
  }
  return recovering.sort((a, b) => a.id - b.id);
}

/** Back to rallying with no wave; the dwell stamp and the recovering set carry over. */
function rallyReset(prev: PostureState): PostureState {
  return { ...INITIAL_POSTURE, since: prev.since, recoveringIds: prev.recoveringIds, recoverAt: prev.recoverAt };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function clamp01(x: number): number {
  return clamp(x, 0, 1);
}
