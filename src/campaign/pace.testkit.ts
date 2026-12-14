import { NEUTRAL_SIDE, type AiTier, type Dot, type Simulation, type Vec2 } from '../core';
import { FogField } from '../render/fog';

export interface CohortRun {
  player: number;
  mode: 'intended' | 'idle-start' | 'blob-central' | 'choke-park' | 'stalled';
  seconds: number;
  winner: string | null;
  stallStartSeconds?: number;
}

export interface PacePrompt {
  seconds: number;
  kind: 'enemy-spawn' | 'enemy-visible' | 'objective' | 'counter';
  detail: string;
  /** Whether this event could be perceived through the player's live fog/HUD. */
  visible: boolean;
}

export interface PaceMetrics {
  durationSeconds: number;
  firstContactSeconds: number | null;
  firstVisibleEnemySeconds: number | null;
  maxPromptGapSeconds: number | null;
  maxVisiblePromptGapSeconds: number | null;
  splitThreatFraction: number;
  combatFraction: number;
  prompts: PacePrompt[];
  thresholds: { A5: boolean; A6: boolean; A7: boolean; A8: boolean; A9: boolean };
  visiblePromptThreshold: boolean;
}

export interface PaceObserverOptions {
  world: { width: number; height: number };
  playerSide?: string;
  enemySide?: string;
  /** Match the definition's contactRange; the simulation default is 0.1. */
  contactRange?: number;
}

interface EnemyCohort { ids: number[]; visible: boolean }
interface Contact { playerId: number; opponentId: number }

/**
 * Read-only headless pace instrumentation. Construct before stepping and call sample
 * after EVERY simulation tick, including the final tick. Combat, births and HUD
 * changes are observed each tick. Fog and split-front geometry update every 0.5
 * simulation seconds, so first visibility is an upper bound with <=0.5 s error.
 * A8 uses time-weighted half-second snapshots; A9 uses every simulation tick.
 * Enemy groups are connected components with 12-unit links. Assets are player-held
 * points/visible owned regions, player civilians and player payloads, not soldiers.
 * No simulation state is written, and real-time campaign playback speed is irrelevant.
 */
export class PaceObserver {
  private readonly player: string;
  private readonly enemy: string;
  private readonly gap: number;
  private readonly fog: FogField;
  private readonly known = new Set<number>();
  private readonly cohorts: EnemyCohort[] = [];
  private readonly prompts: PacePrompt[] = [];
  private readonly counters = new Map<string, number>();
  private readonly crossedCounters = new Set<string>();
  private previousLine = '';
  private lineEpoch = 0;
  private previousTime: number;
  private startTime: number;
  private previousContacts: Contact[];
  private previousOwnCount: number;
  private firstContact: number | null = null;
  private firstVisible: number | null = null;
  private lastSpatialTime = -Infinity;
  private splitThreat = false;
  private splitSeconds = 0;
  private combatSeconds = 0;

  constructor(private readonly sim: Simulation, options: PaceObserverOptions) {
    this.player = options.playerSide ?? 'A';
    this.enemy = options.enemySide ?? 'B';
    this.gap = options.contactRange ?? 0.1;
    this.fog = new FogField({ world: options.world, localTeam: this.player });
    this.previousTime = this.startTime = sim.getElapsed();
    this.previousOwnCount = sim.dots.filter((d) => d.side === this.player).length;
    this.previousContacts = playerContacts(sim.dots, this.player, this.gap);
    for (const d of sim.dots) this.known.add(d.id);
    this.cohorts.push(...clusters(sim.dots.filter((d) => d.side === this.enemy)).map((g) => ({ ids: g.map((d) => d.id), visible: false })));
    this.observeSpatial(this.previousTime);
    this.observeHud(this.previousTime);
  }

  private enemyFighter(dot: Dot): boolean {
    return dot.side === this.enemy && dot.role !== 'civilian' && dot.wild !== true;
  }

  sample(): void {
    const time = this.sim.getElapsed();
    const dt = time - this.previousTime;
    if (dt < 0) throw new Error('PaceObserver requires a monotonic simulation');
    if (dt === 0) return;
    // The last spatial snapshot describes the interval ending at this tick.
    if (this.splitThreat) this.splitSeconds += dt;
    const contacts = playerContacts(this.sim.dots, this.player, this.gap);
    const contactIds = new Set(contacts.map((c) => c.playerId));
    const living = new Set(this.sim.dots.map((d) => d.id));
    // Retain lethal contacts which disappear from the public dot array this step.
    for (const contact of this.previousContacts) {
      const vanished = [contact.playerId, contact.opponentId].some((id) => !living.has(id) && !this.sim.wasEvacuated(id));
      if (vanished) contactIds.add(contact.playerId);
    }
    const ownCount = this.sim.dots.filter((d) => d.side === this.player).length;
    const denominator = Math.max(ownCount, contactIds.size > ownCount ? this.previousOwnCount : ownCount);
    if (contactIds.size > 0) {
      this.firstContact ??= time;
      if (denominator > 0 && contactIds.size / denominator >= 0.1) this.combatSeconds += dt;
    }
    this.previousContacts = contacts;
    this.previousOwnCount = ownCount;

    const fresh = this.sim.dots.filter((d) => d.side === this.enemy && !this.known.has(d.id));
    for (const d of this.sim.dots) this.known.add(d.id);
    for (const group of clusters(fresh)) {
      this.cohorts.push({ ids: group.map((d) => d.id), visible: false });
      this.prompts.push({ seconds: time, kind: 'enemy-spawn', detail: group.map((d) => d.id).join(','), visible: false });
    }
    this.observeHud(time);
    if (time - this.lastSpatialTime >= 0.5 - 1e-8 || this.sim.getMatchResult() !== null) this.observeSpatial(time);
    this.previousTime = time;
  }

  private observeHud(time: number): void {
    const objective = this.sim.getMatchStatus().objective;
    const line = objective?.text ?? '';
    if (line !== this.previousLine) {
      this.lineEpoch++;
      this.prompts.push({ seconds: time, kind: 'objective', detail: line, visible: true });
      this.previousLine = line;
    }
    const values = [objective?.progress, ...(objective?.also ?? [])];
    values.forEach((value, index) => {
      if (!value || value.target === undefined || value.target <= 0) return;
      const key = `${this.lineEpoch}:${index}:${value.label ?? ''}:${value.target}`;
      const fraction = value.done / value.target;
      const previous = this.counters.get(key);
      for (const threshold of [0.5, 0.8]) {
        const crossing = `${key}:${threshold}`;
        if (previous !== undefined && previous < threshold && fraction >= threshold && !this.crossedCounters.has(crossing)) {
          this.prompts.push({ seconds: time, kind: 'counter', detail: `${index}:${threshold * 100}%`, visible: true });
          this.crossedCounters.add(crossing);
        }
      }
      this.counters.set(key, fraction);
    });
  }

  private observeSpatial(time: number): void {
    this.lastSpatialTime = time;
    this.fog.update(this.sim.dots, this.sim.capturePoints, this.sim.regions);
    const enemies = this.sim.dots.filter((d) => d.side === this.enemy);
    const visible = enemies.filter((d) => this.fog.shouldRender(d));
    const visibleIds = new Set(visible.map((d) => d.id));
    if (visible.some((d) => this.enemyFighter(d))) this.firstVisible ??= time;
    for (const cohort of this.cohorts) {
      if (cohort.visible || !cohort.ids.some((id) => visibleIds.has(id))) continue;
      cohort.visible = true;
      const detail = cohort.ids.join(',');
      // A spawn and its visibility are separate proxy channels, not two authored prompts.
      this.prompts.push({ seconds: time, kind: 'enemy-visible', detail, visible: true });
      const spawn = this.prompts.find((p) => p.kind === 'enemy-spawn' && p.detail === detail);
      if (spawn && Math.abs(spawn.seconds - time) < 1e-8) spawn.visible = true;
    }
    const assets: Vec2[] = [
      ...this.sim.capturePoints.filter((p) => p.owner === this.player).map((p) => p.pos),
      ...this.sim.regions.filter((r) => r.owner === this.player && r.marked !== false).map((r) => r.pos),
      ...this.sim.dots.filter((d) => d.side === this.player && d.role === 'civilian').map((d) => d.pos),
      ...this.sim.payloads.filter((p) => p.side === this.player).map((p) => p.pos),
    ];
    const fronts = clusters(enemies.filter((d) => this.enemyFighter(d))).map(center).filter((pos) => assets.some((asset) => distance(pos, asset) <= 60));
    this.splitThreat = fronts.some((front, i) => fronts.slice(i + 1).some((other) => distance(front, other) >= 80));
  }

  finish(): PaceMetrics {
    const durationSeconds = this.previousTime - this.startTime;
    const maxPromptGapSeconds = promptGap(this.prompts.filter((p) => p.kind !== 'enemy-visible'), this.firstContact, this.previousTime);
    const maxVisiblePromptGapSeconds = promptGap(this.prompts.filter((p) => p.visible), this.firstContact, this.previousTime);
    const splitThreatFraction = durationSeconds > 0 ? this.splitSeconds / durationSeconds : 0;
    const combatFraction = durationSeconds > 0 ? this.combatSeconds / durationSeconds : 0;
    return { durationSeconds, firstContactSeconds: this.firstContact, firstVisibleEnemySeconds: this.firstVisible,
      maxPromptGapSeconds, maxVisiblePromptGapSeconds, splitThreatFraction, combatFraction,
      prompts: this.prompts.map((p) => ({ ...p })),
      thresholds: { A5: this.firstVisible !== null && this.firstVisible <= 8 + 1e-8,
        A6: this.firstContact !== null && this.firstContact <= 15 + 1e-8,
        A7: maxPromptGapSeconds !== null && maxPromptGapSeconds <= 20 + 1e-8,
        A8: splitThreatFraction >= 0.4 - 1e-8, A9: combatFraction >= 0.45 - 1e-8 },
      visiblePromptThreshold: maxVisiblePromptGapSeconds !== null && maxVisiblePromptGapSeconds <= 20 + 1e-8 };
  }
}

function distance(a: Vec2, b: Vec2): number { return Math.hypot(a.x - b.x, a.y - b.y); }
function center(dots: readonly Dot[]): Vec2 {
  return { x: dots.reduce((sum, d) => sum + d.pos.x, 0) / dots.length, y: dots.reduce((sum, d) => sum + d.pos.y, 0) / dots.length };
}
function clusters(dots: readonly Dot[]): Dot[][] {
  const remaining = new Set(dots);
  const result: Dot[][] = [];
  while (remaining.size > 0) {
    const first = remaining.values().next().value!;
    const group = [first];
    remaining.delete(first);
    for (let i = 0; i < group.length; i++) for (const dot of remaining) {
      if (distance(group[i]!.pos, dot.pos) > 12) continue;
      remaining.delete(dot);
      group.push(dot);
    }
    result.push(group);
  }
  return result;
}

/** Nearest-target contact follows the public combat geometry, including noncombatants. */
function playerContacts(dots: readonly Dot[], player: string, gap: number): Contact[] {
  const engaged: Contact[] = [];
  const cellSize = Math.max(0.001, ...dots.map((d) => d.radius * 2 + gap));
  const grid = new Map<string, Dot[]>();
  for (const dot of dots) {
    const key = `${Math.floor(dot.pos.x / cellSize)},${Math.floor(dot.pos.y / cellSize)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(dot); else grid.set(key, [dot]);
  }
  for (const attacker of dots) {
    if (attacker.role === 'civilian') continue;
    const cx = Math.floor(attacker.pos.x / cellSize), cy = Math.floor(attacker.pos.y / cellSize);
    let target: Dot | undefined;
    let best = Infinity;
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const other of grid.get(`${cx + x},${cy + y}`) ?? []) {
      if (other.side === attacker.side || (other.side === NEUTRAL_SIDE && other.role === 'civilian')) continue;
      const dist = distance(attacker.pos, other.pos);
      if (dist > attacker.radius + other.radius + gap + 1e-8) continue;
      if (dist < best || (dist === best && other.id < target!.id)) { target = other; best = dist; }
    }
    if (!target) continue;
    if (attacker.side === player) engaged.push({ playerId: attacker.id, opponentId: target.id });
    if (target.side === player) engaged.push({ playerId: target.id, opponentId: attacker.id });
  }
  return engaged;
}

function promptGap(prompts: readonly PacePrompt[], contact: number | null, end: number): number | null {
  if (contact === null) return null;
  let previous = contact, max = 0;
  for (const prompt of [...prompts].sort((a, b) => a.seconds - b.seconds)) {
    if (prompt.seconds < contact) continue;
    max = Math.max(max, prompt.seconds - previous);
    previous = prompt.seconds;
  }
  return Math.max(max, end - previous);
}

type Verdict = boolean | null;
export interface CohortEvaluation {
  thresholds: { A1: Verdict; A2: Verdict; A3: Verdict; A4: Verdict; A10: Verdict; A11: Verdict };
  stalledWindowStarts: number[];
  /** Finite sampled windows cannot prove the spec's universal ANY-window claim. */
  stalledCoverage: 'sampled-windows';
  intendedWins: number;
  medianWinSeconds: number | null;
}

/** Null means insufficient evidence (including malformed or duplicate player cells). */
export function evaluateCohort(runs: readonly CohortRun[], tier: AiTier, missionId: string): CohortEvaluation {
  const complete = (rows: readonly CohortRun[]): boolean => rows.length === 10 && new Set(rows.map((r) => r.player)).size === 10 &&
    rows.every((r) => Number.isFinite(r.seconds) && r.seconds >= 0);
  const loss = (row: CohortRun): boolean => row.winner !== null && row.winner !== 'A';
  const mode = (name: CohortRun['mode']) => runs.filter((r) => r.mode === name);
  const check = (rows: CohortRun[], predicate: (row: CohortRun) => boolean, count: number): Verdict =>
    complete(rows) ? rows.filter(predicate).length >= count : null;
  const intended = mode('intended');
  const winners = intended.filter((r) => r.winner === 'A');
  const times = winners.map((r) => r.seconds).sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const median = times.length === 0 ? null : times.length % 2 === 1 ? times[mid]! : (times[mid - 1]! + times[mid]!) / 2;
  const windows = [...new Set(mode('stalled').flatMap((r) => r.stallStartSeconds === undefined ? [] : [r.stallStartSeconds]))].sort((a, b) => a - b);
  const stalled = windows.map((start) => {
    const rows = mode('stalled').filter((r) => r.stallStartSeconds === start);
    return rows.some((r) => r.seconds <= start) ? null : check(rows, loss, 7);
  });
  const [minimum, maximum] = tier === 'easy' ? [8, 10] : tier === 'medium' ? [6, 9] : [3, 8];
  return { thresholds: {
    A1: tier !== 'medium' ? null : check(mode('idle-start'), (r) => loss(r) && r.seconds <= (missionId === 'pass' ? 120 : 90) + 1e-8, 10),
    A2: tier !== 'medium' ? null : check(mode('blob-central'), (r) => loss(r) && r.seconds <= 150 + 1e-8, 10),
    A3: tier !== 'medium' ? null : check(mode('choke-park'), loss, 8),
    A4: tier !== 'medium' || windows.length === 0 || stalled.some((v) => v === null) ? null : stalled.every((v) => v === true),
    A10: !complete(intended) ? null : median !== null && median >= 120 - 1e-8 && median <= 240 + 1e-8,
    A11: !complete(intended) ? null : winners.length >= minimum && winners.length <= maximum,
  }, intendedWins: winners.length, medianWinSeconds: median, stalledWindowStarts: windows, stalledCoverage: 'sampled-windows' };
}
