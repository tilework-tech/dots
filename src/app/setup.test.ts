/**
 * Behavior tests for the match-setup builder (Slice I core). Everything drives the
 * public boundary: the participant roster a backfill produces, the `{ ok, ... }`
 * verdict `buildMatchDefinition` returns, and — through `createMatchSimulation` — a
 * real match on the minted definition (a generated point map, an authored
 * escort/ctf map, and a closed-loop objective-AI capture). No type/shape assertions.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { capturePointsOf, flagsOf, generate5cp, obstaclesOf, parseMapData, payloadsOf, regionsOf, spawnZonesOf } from '../core/index';
import type { MapData, SideId, Theme } from '../core/index';
import { distance, vec } from '../core/vec2';
import { LockstepSession } from '../net/lockstep';
import { AiController, SinglePlayerDriver } from '../ai/index';
import { createMatchSimulation } from './match';
import { buildMatchDefinition, buildParticipants, objectivesForDef, quickStartMatch, soloMatchDefinition } from './setup';

const DT = 1 / 60;

/** Load an authored map from the repo-root `maps/` directory (cwd-independent). */
function readAuthoredMap(name: string): MapData {
  const raw = readFileSync(fileURLToPath(new URL(`../../maps/${name}`, import.meta.url)), 'utf8');
  const result = parseMapData(raw);
  if (!result.ok) throw new Error(`failed to parse ${name}: ${result.reason}`);
  return result.map;
}

it('Quick Start rolls a fresh procedural Domination match against Medium AI each time', () => {
  const draws = [0.25, 0.75];
  const random = () => draws.shift()!;
  const matches = [quickStartMatch(random), quickStartMatch(random)].map(result => {
    if (!result.ok) throw Error(result.reason);
    expect(result.def.modeId).toBe('domination');
    expect(result.def.participants).toMatchObject([{ kind: 'human' }, { kind: 'ai', aiTier: 'medium' }]);
    expect(result.def.tuning.villages?.sites).toHaveLength(4);
    return result.def;
  });
  expect(matches[0]!.seed).not.toBe(matches[1]!.seed);
  expect(matches[0]!.map).not.toEqual(matches[1]!.map);
});

describe('buildParticipants — AI backfill', () => {
  it('fills a 3v3 that has 2 humans with 4 AI, three controllers per side, humans split', () => {
    const participants = buildParticipants({ sides: 2, perSide: 3 }, 2, 'medium');

    expect(participants).toHaveLength(6);
    expect(participants.filter((p) => p.kind === 'ai')).toHaveLength(4);
    const bySide = (side: SideId) => participants.filter((p) => p.side === side);
    expect(bySide('A')).toHaveLength(3);
    expect(bySide('B')).toHaveLength(3);
    // Round-robin fairness: the two humans land on different sides, not stacked.
    const humanSides = participants.filter((p) => p.kind === 'human').map((p) => p.side).sort();
    expect(humanSides).toEqual(['A', 'B']);
    // Backfilled AI carry the requested tier.
    expect(participants.filter((p) => p.kind === 'ai').every((p) => p.aiTier === 'medium')).toBe(true);
    // Ids are unique.
    expect(new Set(participants.map((p) => p.id)).size).toBe(6);
  });

  it('builds a 1v1 solo roster of human A vs AI B keyed on the bare side ids', () => {
    const participants = buildParticipants({ sides: 2, perSide: 1 }, 1, 'hard');

    expect(participants).toHaveLength(2);
    const a = participants.find((p) => p.side === 'A')!;
    const b = participants.find((p) => p.side === 'B')!;
    expect(a).toMatchObject({ id: 'A', kind: 'human' });
    expect(b).toMatchObject({ id: 'B', kind: 'ai', aiTier: 'hard' });
  });

  it('clamps the human count into the available slots (all-AI floor, all-human ceiling)', () => {
    // Zero humans → an all-AI arena roster.
    const allAi = buildParticipants({ sides: 2, perSide: 1 }, 0, 'easy');
    expect(allAi.filter((p) => p.kind === 'human')).toHaveLength(0);
    expect(allAi.filter((p) => p.kind === 'ai')).toHaveLength(2);
    // More humans than slots → every slot is human, no AI.
    const allHuman = buildParticipants({ sides: 2, perSide: 1 }, 5, 'easy');
    expect(allHuman.filter((p) => p.kind === 'human')).toHaveLength(2);
    expect(allHuman.filter((p) => p.kind === 'ai')).toHaveLength(0);
  });
});

describe('buildMatchDefinition — point modes on authored maps', () => {
  const POINT_MODES = ['linear-cp', 'koth', 'domination', 'attack-defend'] as const;

  it.each(POINT_MODES)('mints a valid, steppable %s match', (modeId) => {
    const result = buildMatchDefinition({
      modeId,
      seed: 4,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { sim, world } = createMatchSimulation(result.def);
    // The generated map — its actual capture points, not just a matching count —
    // wired through to the running sim.
    expect(sim.capturePoints.map((p) => p.id)).toEqual(capturePointsOf(result.def.map!).map((p) => p.id));
    expect(world).toEqual(result.def.map!.bounds);
    // Both sides mustered from the map's spawn zones (not the origin / a point).
    expect(sim.dots.length).toBe(result.def.tuning.armySize * result.def.participants.length);
    expect(() => sim.step(DT)).not.toThrow();
  });

  it.each(POINT_MODES)('takes a company about four uncontested seconds to capture in %s', (modeId) => {
    const built = soloMatchDefinition(modeId, 4, 'medium');
    if (!built.ok) throw new Error(built.reason);
    const { sim } = createMatchSimulation(built.def);
    const setup = built.def.ruleset?.assault?.setupTicks ?? 0;
    for (let t = 0; t < setup; t++) sim.step(DT);
    const point = sim.capturePoints.find((p) => p.owner !== 'A')!;
    const original = point.owner;
    const company = sim.dots.filter((d) => d.side === 'A').slice(0, 6);
    for (const [i, d] of company.entries()) {
      d.pos = vec(point.pos.x + (i % 3) * 2 - 2, point.pos.y + Math.floor(i / 3) * 2 - 1);
    }
    for (let t = 0; t < 3.9 * 60; t++) sim.step(DT);
    expect(point.owner).toBe(original);
    for (let t = 0; t < 0.2 * 60; t++) sim.step(DT);
    expect(point.owner).toBe('A');
  });

  it('seeds defender-owned, lock-on-capture points for attack/defend', () => {
    const result = buildMatchDefinition({
      modeId: 'attack-defend',
      seed: 2,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const points = capturePointsOf(result.def.map!);
    // The defender ('B') owns every point at the start; the attacker ('A') captures.
    expect(points.every((p) => p.owner === 'B')).toBe(true);
    expect(points.every((p) => p.lockOnCapture)).toBe(true);
  });
});

describe('buildMatchDefinition — authored rotations and legacy options', () => {
  /** A 1v1 setup with a legacy theme preference; `modeId` overridable. */
  function themed(params: { theme: Theme; seed: number; modeId?: string }) {
    return buildMatchDefinition({
      modeId: params.modeId ?? 'linear-cp',
      seed: params.seed,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      theme: params.theme,
    });
  }

  it('gives themed attack/defend a defended, sequential, attacker-only front', () => {
    for (const theme of ['freight-yard', 'harbor'] as const) {
      const result = themed({ theme, seed: 7, modeId: 'attack-defend' });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const points = capturePointsOf(result.def.map!);
      expect(points.length).toBeGreaterThan(0);
      for (const point of points) {
        expect(point.owner).toBe('B');
        expect(point.capturableBy).toEqual(['A']);
        expect(point.lockOnCapture).toBe(true);
      }
      const { sim } = createMatchSimulation(result.def);
      expect(() => sim.step(DT)).not.toThrow();
    }
  });
});

describe('buildMatchDefinition — authored objective maps', () => {
  it('mints a steppable escort match, seeding the attacking army at the left deployment', () => {
    const map = readAuthoredMap('escort.json');
    const result = buildMatchDefinition({
      modeId: 'escort',
      seed: 1,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      map,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { sim } = createMatchSimulation(result.def);
    expect(sim.payloads.length).toBe(payloadsOf(map).length);
    expect(sim.dots.length).toBe(result.def.tuning.armySize * 2);
    const spawnA = spawnZonesOf(map).find(z => z.side === 'A')!;
    const aDots = sim.dots.filter((d) => d.side === 'A');
    expect(aDots.every((d) => distance(d.pos, spawnA.pos) < 15)).toBe(true);
    expect(() => sim.step(DT)).not.toThrow();
  });

  it('mints a steppable ctf match from the authored flag map', () => {
    const map = readAuthoredMap('ctf.json');
    const result = buildMatchDefinition({
      modeId: 'ctf',
      seed: 1,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      map,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { sim } = createMatchSimulation(result.def);
    // Both flags and both base regions wired into the running sim.
    expect(sim.flags.length).toBe(flagsOf(map).length);
    expect(sim.regions.length).toBe(regionsOf(map).length);
    expect(() => sim.step(DT)).not.toThrow();
  });
});

describe('buildMatchDefinition — rejections (structured, never throws)', () => {
  it('rejects a side layout the mode does not support', () => {
    const result = buildMatchDefinition({
      modeId: 'koth',
      seed: 1,
      layout: { sides: 2, perSide: 3 },
      humanCount: 1,
      aiTier: 'hard',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/does not support/i);
  });

  it('rejects a map missing the mode required entity', () => {
    const escortMap = readAuthoredMap('escort.json'); // payload only — no flag / region
    const result = buildMatchDefinition({
      modeId: 'ctf',
      seed: 1,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
      map: escortMap,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/map.*choose.*map/i);
  });

  it('rejects an unknown mode id', () => {
    const result = buildMatchDefinition({
      modeId: 'not-a-real-mode',
      seed: 1,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/mode.*choose.*mode/i);
  });
});

describe('buildMatchDefinition → objective AI on an authored map (koth)', () => {
  function buildKoth(seed: number) {
    const result = buildMatchDefinition({
      modeId: 'koth',
      seed,
      layout: { sides: 2, perSide: 1 },
      humanCount: 1,
      aiTier: 'hard',
    });
    if (!result.ok) throw new Error(result.reason);
    const { sim } = createMatchSimulation(result.def);
    const spawnA = spawnZonesOf(result.def.map!).find((z) => z.side === 'A')!;
    const session = new LockstepSession({ localPlayer: 'A' });
    const controller = new AiController('B', { difficulty: 'hard', objectivesFor: objectivesForDef(result.def) });
    const driver = new SinglePlayerDriver(session, controller);
    return { sim, driver, spawnA };
  }

  it('drives the AI army onto the authored hill and captures it (take + hold)', () => {
    const { sim, driver, spawnA } = buildKoth(3);
    // Hold the human side back at its spawn so B can capture the hill uncontested.
    driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [vec(spawnA.pos.x, spawnA.pos.y)] });

    // 60 s of headroom: B must cross the map (~5 s) and hold the hill to a capture
    // (< 1 s). The early-exit means a healthy AI resolves in a few hundred ticks;
    // the ceiling only guards against a wandering / stranded regression.
    const CAPTURE_BUDGET_TICKS = 3600;
    for (let t = 0; t < CAPTURE_BUDGET_TICKS && sim.capturePoints[0]!.owner !== 'B'; t++) {
      driver.runFrame(sim, DT, 1);
    }

    expect(sim.capturePoints[0]!.owner).toBe('B');
  });
});

describe('soloMatchDefinition — the solo-vs-AI launch policy', () => {
  // Every generated-map solo mode routes through the builder; the roster policy is
  // mode-independent, so one assertion per mode suffices — steppability is already
  // covered by the `buildMatchDefinition` suite.
  const SOLO_MODES = ['linear-cp', 'koth', 'domination', 'attack-defend'] as const;

  it.each(SOLO_MODES)('mints a 1-human-1-AI %s roster with an objective-driven AI', (modeId) => {
    const result = soloMatchDefinition(modeId, 1, 'medium');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const def = result.def;

    // The solo policy: exactly one human controller and one AI backfill, at 1v1.
    expect(def.participants.filter((p) => p.kind === 'human')).toHaveLength(1);
    const ai = def.participants.filter((p) => p.kind === 'ai');
    expect(ai).toHaveLength(1);
    expect(ai[0]!.aiTier).toBe('medium');
    // The chosen mode supplies an objective source, so the backfilled opponent plays
    // the mode (not the idle legacy lane).
    expect(objectivesForDef(def)).not.toBeUndefined();
  });

  // The authored-map solo modes (no generated geometry): the solo route must forward
  // the authored map, minting the solo roster + an objective source; without it, the
  // builder's guard refuses (the DOM caller falls back to the menu). CTF's map is
  // rot180-symmetric, so the human (side A) and AI (side B) each fetch the enemy flag.
  it.each([
    ['escort', 'escort.json'],
    ['ctf', 'ctf.json'],
  ] as const)('forwards a custom %s map and supplies a shipped map when omitted', (modeId, mapFile) => {
    const withMap = soloMatchDefinition(modeId, 1, 'medium', readAuthoredMap(mapFile));
    expect(withMap.ok).toBe(true);
    if (withMap.ok) {
      const def = withMap.def;
      expect(def.participants.filter((p) => p.kind === 'human')).toHaveLength(1);
      expect(def.participants.filter((p) => p.kind === 'ai')).toHaveLength(1);
      expect(objectivesForDef(def)).not.toBeUndefined();
    }

    const noMap = soloMatchDefinition(modeId, 1, 'medium');
    expect(noMap.ok).toBe(true);
    if (noMap.ok) expect(noMap.def.map!.presentation?.id).toBeTruthy();
  });

  // The playground's "Play this map" hands the exact map it previewed to the solo
  // launch as an authored map (theme omitted), so the launched geometry is a verbatim
  // snapshot of the preview — never a fresh regeneration that could diverge.
  it('launches a previewed themed map verbatim when it is handed in as the authored map', () => {
    const previewed = generate5cp({ theme: 'harbor', seed: 31 });
    expect(previewed.ok).toBe(true);
    if (!previewed.ok) return;

    // Launch with a DIFFERENT seed than the one that produced the preview: the launched
    // geometry can only match the preview if the handed-in map is used verbatim, never
    // regenerated from the launch seed.
    const result = soloMatchDefinition('linear-cp', 999, 'medium', previewed.map);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Same obstacles — full footprint geometry and positions — as the previewed map: the
    // map launched is the map shown in the playground.
    const launched = obstaclesOf(result.def.map!).map((o) => ({ pos: o.pos, footprint: o.footprint }));
    const preview = obstaclesOf(previewed.map).map((o) => ({ pos: o.pos, footprint: o.footprint }));
    expect(launched).toEqual(preview);
    // And it is a real, steppable match.
    const { sim } = createMatchSimulation(result.def);
    expect(() => sim.step(DT)).not.toThrow();
  });
});
