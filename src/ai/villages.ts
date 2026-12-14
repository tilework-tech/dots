/**
 * The village planner (every mode with villages): beside the posture brain's fight for the main
 * objective, it keeps standing detachments that take villages, leave a small garrison in the
 * ones held (a single man in a village freezes an enemy's claim), come back to defend a held
 * village under threat, and raid enemy companies on the road between their village and
 * their army. It only ever spends a share of the healthy army (the plan's `share`), so the
 * main fight always keeps most men; the share shrinks while the main objective is under
 * threat or being lost, and grows while the enemy out-earns it in villages.
 *
 * Membership is sticky across cycles (a detachment keeps its men until its job ends), and
 * every choice breaks ties by index and id, so the planner is deterministic and lockstep-safe.
 */

import { DEFAULT_DOT_MAX_HP } from '../core/dot';
import type { SideId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { distanceSq } from '../core/vec2';
import type { Goal, Squad } from './goals';
import type { CyclePlan } from './posture';
import type { BoardView, DotView, VillageView } from './view';

/**
 * How a side weighs villages against the main objective. `ignore` never goes for them (the
 * pre-village AI); `balanced` is the default; `economy` spends more men on villages early;
 * `raider` keeps a larger hunting party for enemy companies.
 */
export type VillagePlan = 'ignore' | 'balanced' | 'economy' | 'raider';

interface PlanKnobs {
  /** Share of the healthy army detachments may hold at once. */
  share: number;
  /** Men left in a held village with no enemy near. */
  garrison: number;
  /** Whether it hunts enemy companies on the road. */
  raids: boolean;
  /** Seconds from the start during which the share is raised (and one party may leave regardless of the home match). */
  openingSeconds: number;
  /** The army at home keeps at least this share of the enemy's main body. */
  homeMatch: number;
}

const KNOBS: Record<VillagePlan, PlanKnobs> = {
  ignore: { share: 0, garrison: 0, raids: false, openingSeconds: 0, homeMatch: 1 },
  balanced: { share: 0.45, garrison: 2, raids: true, openingSeconds: 60, homeMatch: 0.95 },
  economy: { share: 0.6, garrison: 2, raids: false, openingSeconds: 120, homeMatch: 0.7 },
  raider: { share: 0.4, garrison: 1, raids: true, openingSeconds: 30, homeMatch: 0.85 },
};

/** A party sent to take a village: a full capture crowd. */
const TAKE_PARTY = 6;
/** Foes this close to a village threaten it. */
const THREAT_RADIUS = 30;
/** Healthy enough to detach: this share of full health. */
const HEALTHY = 0.7;
/** A man this close to a foe is in the fight and is not peeled off. */
const IN_FIGHT = 12;
/** Enemy village men within this of each other march as one column. */
const COLUMN_GAP = 14;
/** A column this close to a non-village enemy has rejoined its army: no longer a raid target. */
const JOINED = 18;
/** A raid goes only for a column within this of the raiders' gathering point. */
const RAID_REACH = 110;

type JobKind = 'take' | 'hold' | 'raid';

interface Job {
  kind: JobKind;
  /** Village index for take/hold; column key (lowest enemy id) for a raid. */
  key: number;
  ids: number[];
}

export class VillagePlanner {
  private readonly knobs: PlanKnobs;
  private jobs: Job[] = [];

  constructor(plan: VillagePlan) {
    this.knobs = KNOBS[plan];
  }

  /** The dots held by detachments since the last cycle (the posture plans without them). */
  held(): Set<number> {
    const out = new Set<number>();
    for (const j of this.jobs) for (const id of j.ids) out.add(id);
    return out;
  }

  /**
   * Re-staff the detachments over the whole board and take their men out of the plan's
   * squads. `plan` was made without the previous cycle's detachment men.
   */
  apply(plan: CyclePlan, view: BoardView, me: SideId): CyclePlan {
    const villages = view.villages ?? [];
    if (villages.length === 0 || this.knobs.share === 0) {
      this.jobs = [];
      return plan;
    }
    const mine = view.dots.filter((d) => d.team === me && d.hp > 0);
    const foes = view.dots.filter((d) => d.team !== me && d.hp > 0);
    const byId = new Map(mine.map((d) => [d.id, d]));
    const recovering = new Set(plan.squads.filter((s) => s.goal.kind === 'recover').flatMap((s) => s.dotIds));
    const healthy = (d: DotView): boolean => d.hp >= DEFAULT_DOT_MAX_HP * HEALTHY && !recovering.has(d.id);
    const inFight = (d: DotView): boolean => foes.some((f) => distanceSq(f.pos, d.pos) < IN_FIGHT * IN_FIGHT);
    const threat = (v: VillageView): number => foes.filter((f) => !f.civilian && distanceSq(f.pos, v.pos) < THREAT_RADIUS * THREAT_RADIUS).length;

    // Budget: a share of the healthy army, less while the main objective is threatened.
    const fighters = mine.filter((d) => !d.civilian);
    let share = this.knobs.share;
    if (view.elapsed < this.knobs.openingSeconds) share = Math.min(0.75, share * 1.6);
    const income = (side: SideId): number => villages.filter((v) => v.owner === side).reduce((a, v) => a + (v.company[side] ?? 0), 0);
    const foe = (view.sides ?? ['A', 'B']).find((s) => s !== me) ?? 'B';
    if (income(foe) > income(me)) share += 0.1;
    // The main objective comes first. The enemy's main body is every fighter of theirs not out at
    // a village or marching from one; never detach men the army at home needs to match it, and
    // with home outnumbered (or the anchor under a threat it cannot meet) call the parties out
    // taking villages or hunting columns back (garrisons stay put).
    const atVillage = (d: DotView): boolean => villages.some((v) => distanceSq(d.pos, v.pos) < THREAT_RADIUS * THREAT_RADIUS);
    const enemyMain = foes.filter((f) => !f.civilian && f.villager !== true && !atVillage(f)).length;
    const away = new Set(this.jobs.flatMap((j) => j.ids));
    const atHome = fighters.filter((d) => !away.has(d.id)).length;
    const opening = view.elapsed < this.knobs.openingSeconds;
    const match = this.knobs.homeMatch;
    const recall = (!opening && atHome < enemyMain * match) || (plan.reads.anchorThreat > 0 && plan.reads.anchorThreat >= plan.reads.wave);
    if (recall) share *= 0.5;
    // In the opening one capture party may leave even against a full enemy army.
    const spare = Math.max(fighters.length - Math.ceil(enemyMain * match), opening ? TAKE_PARTY : 0);
    const budget = Math.max(0, Math.min(Math.floor(fighters.length * share), spare));

    // Keep the living members of jobs that still make sense.
    const columns = this.knobs.raids ? enemyColumns(foes) : [];
    const kept: Job[] = [];
    for (const job of this.jobs) {
      const ids = job.ids.filter((id) => byId.has(id) && (healthy(byId.get(id)!) || inFight(byId.get(id)!)));
      if (ids.length === 0) continue;
      if (recall && job.kind !== 'hold') continue;
      if (job.kind === 'raid') {
        if (columns.some((c) => c.key === job.key)) kept.push({ ...job, ids });
        continue;
      }
      const v = villages[job.key]!;
      if (job.kind === 'take' && v.owner === me) kept.push({ kind: 'hold', key: job.key, ids });
      else if (job.kind === 'hold' && v.owner !== me) kept.push({ kind: 'take', key: job.key, ids });
      else kept.push({ ...job, ids });
    }
    // A quiet held village keeps only its garrison; the rest go back to the army.
    for (const job of kept) {
      if (job.kind !== 'hold') continue;
      const v = villages[job.key]!;
      const want = threat(v) > 0 ? Math.min(8, threat(v) + 2) : this.knobs.garrison;
      if (job.ids.length > want) {
        job.ids = [...job.ids].sort((a, b) => distanceSq(byId.get(a)!.pos, v.pos) - distanceSq(byId.get(b)!.pos, v.pos) || a - b).slice(0, want);
      }
    }
    const jobs = kept.filter((j) => j.ids.length > 0);
    const used = (): number => jobs.reduce((a, j) => a + j.ids.length, 0);
    const assigned = new Set(jobs.flatMap((j) => j.ids));
    const free = (): DotView[] => fighters.filter((d) => !assigned.has(d.id) && healthy(d) && !inFight(d));
    const draft = (job: Job, n: number, at: Vec2): void => {
      const pick = free().sort((a, b) => distanceSq(a.pos, at) - distanceSq(b.pos, at) || a.id - b.id).slice(0, Math.max(0, n));
      for (const d of pick) {
        job.ids.push(d.id);
        assigned.add(d.id);
      }
    };
    const jobFor = (kind: JobKind, key: number): Job => {
      let job = jobs.find((j) => j.kind === kind && j.key === key);
      if (job === undefined) jobs.push((job = { kind, key, ids: [] }));
      return job;
    };

    // 1. Defend held villages under threat, then keep garrisons in the quiet ones.
    villages.forEach((v, i) => {
      if (v.owner !== me) return;
      const t = threat(v);
      const want = t > 0 ? Math.min(8, t + 2) : this.knobs.garrison;
      const job = jobFor('hold', i);
      if (job.ids.length < want) draft(job, Math.min(want - job.ids.length, budget - used()), v.pos);
    });
    // 2. Raid enemy columns on the road while they are small enough to beat.
    const home = view.spawn[me] ?? { x: 0, y: 0 };
    for (const c of recall ? [] : columns) {
      if (budget - used() < c.size + 2) break;
      const job = jobFor('raid', c.key);
      const need = c.size + 2 - job.ids.length;
      if (need <= 0) continue;
      const near = free().filter((d) => distanceSq(d.pos, c.pos) < RAID_REACH * RAID_REACH);
      if (job.ids.length === 0 && near.length < c.size + 2) {
        jobs.splice(jobs.indexOf(job), 1);
        continue;
      }
      draft(job, need, c.pos);
    }
    // 3. Take the most valuable villages within reach: worth more nearer the enemy and when
    //    taking it from the enemy (it costs them a company too); cheaper nearer home.
    const order = villages
      .map((v, i) => ({ v, i }))
      .filter(({ v }) => v.owner !== me)
      .map(({ v, i }) => {
        const enemyNear = threat(v);
        const value = (v.company[me] ?? 0) * (v.owner === null ? 1 : 1.8);
        const cost = 1 + Math.sqrt(distanceSq(v.pos, home)) / 120 + enemyNear / 4;
        return { i, v, enemyNear, score: value / cost };
      })
      .sort((a, b) => b.score - a.score || a.i - b.i);
    for (const { i, v, enemyNear } of recall ? [] : order) {
      const want = Math.max(TAKE_PARTY, enemyNear + 3);
      const job = jobFor('take', i);
      const left = budget - used();
      if (job.ids.length === 0 && left < want) {
        jobs.splice(jobs.indexOf(job), 1);
        continue;
      }
      if (job.ids.length < want) draft(job, Math.min(want - job.ids.length, left), v.pos);
    }

    this.jobs = jobs.filter((j) => j.ids.length > 0).map((j) => ({ ...j, ids: [...j.ids].sort((a, b) => a - b) }));
    if (this.jobs.length === 0) return plan;
    const taken = new Set(this.jobs.flatMap((j) => j.ids));
    const squads: Squad[] = plan.squads.map((s) => ({ ...s, dotIds: s.dotIds.filter((id) => !taken.has(id)) })).filter((s) => s.dotIds.length > 0);
    for (const job of this.jobs) {
      const target = job.kind === 'raid' ? columns.find((c) => c.key === job.key)!.aim : villages[job.key]!.pos;
      const goal: Goal = { kind: 'attack', role: `village-${job.kind}-${job.key}`, pointIndex: -1, target: { x: target.x, y: target.y }, score: 1 };
      squads.push({ goal, dotIds: job.ids });
    }
    return { ...plan, squads, goals: squads.map((s) => s.goal), state: { ...plan.state, strikeIds: plan.state.strikeIds.filter((id) => !taken.has(id)) } };
  }
}

interface Column {
  key: number;
  size: number;
  pos: Vec2;
  /** Where to meet it: a little ahead of the column along its march. */
  aim: Vec2;
}

/** Enemy village men on the march, in columns, away from the rest of their army. */
function enemyColumns(foes: readonly DotView[]): Column[] {
  const marching = foes.filter((d) => d.villager === true && !d.arrived).sort((a, b) => a.id - b.id);
  const army = foes.filter((d) => d.villager !== true && !d.civilian);
  const seen = new Set<number>();
  const out: Column[] = [];
  for (const d of marching) {
    if (seen.has(d.id)) continue;
    const members = [d];
    seen.add(d.id);
    for (let k = 0; k < members.length; k++) {
      for (const o of marching) {
        if (seen.has(o.id) || distanceSq(o.pos, members[k]!.pos) > COLUMN_GAP * COLUMN_GAP) continue;
        seen.add(o.id);
        members.push(o);
      }
    }
    const pos = { x: members.reduce((a, m) => a + m.pos.x, 0) / members.length, y: members.reduce((a, m) => a + m.pos.y, 0) / members.length };
    if (army.some((a) => distanceSq(a.pos, pos) < JOINED * JOINED)) continue;
    const vel = { x: members.reduce((a, m) => a + m.vel.x, 0) / members.length, y: members.reduce((a, m) => a + m.vel.y, 0) / members.length };
    // `vel` is world units per second: aim two seconds ahead.
    out.push({ key: d.id, size: members.length, pos, aim: { x: pos.x + vel.x * 2, y: pos.y + vel.y * 2 } });
  }
  return out.sort((a, b) => a.size - b.size || a.key - b.key);
}
