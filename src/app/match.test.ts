import { describe, expect, it } from 'vitest';
import { cloneMatchDefinition, linearCpMatchDefinition, MATCH_DEFINITION_VERSION, NEUTRAL_SIDE } from '../core/matchdef';
import type { MatchDefinition } from '../core/matchdef';
import { capturePointsOf, createCapturePoint, createFlag, DEFAULT_TUNING, flagsOf, parseMapData } from '../core/index';
import type { Entity, MapData, Side, Tuning } from '../core/index';
import { vec } from '../core/vec2';
import type { Ruleset } from '../core/ruleset';
import { linearCpMode } from '../modes/linear-cp';
import { runArena } from '../replay/arena';
import { createMatchSimulation } from './match';
import { getScenario, listScenarios } from '../campaign/catalogue';
import { PLAYER_SIDE, scenarioMatchDefinition } from '../campaign/scenario';
import { applyMoveOrder } from '../input/order';
import { WILD_FLEE_RADIUS } from '../core/simulation';
import type { Simulation } from '../core/simulation';

const DT = 1 / 60;

/** A compact, fully-ordered signature of a match's final observable state. */
function signature(sim: Simulation, ticks: number): string {
  const dots = [...sim.dots]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}:${d.side}:${d.pos.x}:${d.pos.y}:${d.hp}`)
    .join('|');
  const points = sim.capturePoints
    .map((p) => `${p.owner ?? '-'}:${p.capturingSide ?? '-'}:${p.captureProgress}`)
    .join('|');
  const result = sim.getMatchResult();
  const res = result === null ? 'none' : `${result.winner ?? 'draw'}:${result.reason}`;
  return `ticks=${ticks} pools=${sim.getPool('A')},${sim.getPool('B')} result=${res}\n dots=${dots}\n points=${points}`;
}

/**
 * The exact final-state signature of a linear-cp match (AI-vs-AI, seed 7,
 * hard/hard, 900 ticks, historical tuning). Pins the whole build+run pipeline
 * (layout-from-seed → army seeding → tuning → AI → sim steps) so any drift in
 * linear-cp behavior fails loudly.
 */
// Re-pinned for cohesion and contact resistance: engagements now persist longer.
// Re-pinned for manoeuvre combat (WS3): real acceleration, drawn-route bends, halted dots that close on a nearby foe, flank and envelopment damage. Re-pinned again for the skirmish opening and pace: a human army waits for its first order, at most six dots count on a point, and held points speed respawns. And again for the AI's pincer: medium and hard split a wave that clearly outweighs its opposition into a pinning half and a flanking half.
// Re-pinned: replacements walk up from their side's rear edge (`Tuning.arrivals`) and the pool is 44.
// Re-pinned for the pathing rework (cover-aware formation slots, settling orders, progress watchdog).
// Re-pinned for the reinforcements setting: the skirmish pool defaults to 100 (every other field unchanged).
const GOLDEN_SEED7_HARD_900 =
  "ticks=900 pools=98,97 result=none\n dots=1:A:123.75965384127963:28.689761830440656:7|2:A:122.45713818448205:27.165992188967422:7|3:A:126.49561581502206:23.810423803218928:1.8333333333333428|4:A:123.55066061291993:24.680762067847077:6.566666666666668|5:A:108.20480639598364:25.540068889700393:3.766666666666678|6:A:126.25813156697245:19.78371982802304:4.166666666666677|7:A:129.00338857794065:27.28584984849167:5.433333333333339|8:A:125.4126605686849:25.370697808828684:7|9:A:108.95724290914544:23.687006749981133:4.000000000000011|11:A:122.94678339203327:22.215266789543286:7|12:A:126.27587225948679:21.758364155052337:7|13:A:114.22707834140651:21.958182780346114:2.266666666666678|14:A:128.0876593982675:22.65559441620371:4.400000000000009|15:A:115.38791914404628:26.491053339391275:3.033333333333347|16:A:124.73544704291419:23.039515110914653:7|17:A:128.1832331363685:29.130756903908395:7|18:A:126.04047442039963:29.13394067906285:7|20:A:131.3525396389863:30.12409810656883:3.300000000000011|21:A:125.12914768968682:27.330289771284296:7|22:A:127.09487617712783:27.475754424498106:7|23:A:130.67500806874216:28.287190786797858:4.800000000000008|24:A:127.30350608536615:25.527090627843705:1.6666666666666798|25:B:128.1308621844764:19.103851610982296:1.733333333333345|26:B:129.9516437271452:22.767296704192834:6.933333333333334|27:B:128.9439916160319:20.928452689289866:6.800000000000001|28:B:132.05565202728692:19.41852070342815:7|29:B:131.92708539282788:22.86174086457935:7|30:B:130.9418793323664:21.059143699208555:7|31:B:145.8728919586031:21.0016850812042:3.266666666666679|33:B:132.81401116949837:28.595010560436958:5.0666666666666735|34:B:134.01386842093166:19.449059453335746:7|35:B:150.6028513099334:23.3403324404062:1.2333333333333407|36:B:134.91495243546566:21.245110399812898:7|37:B:147.56483384605568:24.68173783073965:0.6000000000000065|38:B:131.13929743823408:26.40917845836505:6.833333333333334|39:B:130.90614055029587:24.4282333780487:7|40:B:130.06359129861076:19.285933378660747:6.866666666666667|42:B:132.95985807617254:21.14858351771064:7|43:B:129.20827918955504:25.350033097248193:4.366666666666676|44:B:132.7990401980603:24.61996413702267:7|46:B:133.12512081212498:26.585096906700425:7|47:B:132.37957413854033:17.10710088346171:3.1333333333333444|48:B:134.54829632190942:23.693074132488707:7|49:A:11.152675250837865:35.78457455129871:7\n points=A:-:0|A:-:0|-:B:0.0013888888888888887|B:-:0|B:-:0";

describe('createMatchSimulation from a MatchDefinition', () => {
  it('reproduces the original linear-cp march for a known seed (golden parity)', () => {
    const def = linearCpMatchDefinition({ seed: 7 });
    delete def.tuning.maxSpeed;
    const { sim, ticks } = runArena({ def, tiers: { A: 'hard', B: 'hard' }, maxTicks: 900 });
    expect(signature(sim, ticks)).toBe(GOLDEN_SEED7_HARD_900);
  });
});

describe('createMatchSimulation ruleset wiring', () => {
  it('drives victory through a MatchDefinition’s ruleset when one is supplied', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'instant-a',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const def: MatchDefinition = { ...linearCpMatchDefinition({ seed: 7 }), ruleset };
    const { sim } = createMatchSimulation(def);

    sim.step(DT);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'instant-a' });
  });

  it('resolves the linear-cp round-timer buzzer by the furthest-advanced front', () => {
    // Three points, split ownership (A leads 2–1, so no side owns all), a fast round
    // timer, and no participants (no dots move or flip ownership). The ruleset's buzzer
    // ends the round in a draw; the linear-cp mode's end-resolver — resolved from
    // def.modeId and wired by createMatchSimulation — upgrades it to the furthest-front
    // winner (a rule the closed ruleset vocabulary cannot express).
    const points = [
      createCapturePoint({ id: 'cp0', pos: vec(0, 0), radius: 10, owner: 'A' }),
      createCapturePoint({ id: 'cp1', pos: vec(40, 0), radius: 10, owner: 'A' }),
      createCapturePoint({ id: 'cp2', pos: vec(80, 0), radius: 10, owner: 'B' }),
    ];
    const map: MapData = {
      version: 1,
      bounds: { width: 200, height: 100 },
      symmetry: 'none',
      entities: points,
    };
    const sides: Side[] = [
      { id: 'A', color: '#3b82f6' },
      { id: 'B', color: '#ef4444' },
    ];
    const tuning: Tuning = { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit: 0.1 }; // ~6 ticks
    const def: MatchDefinition = {
      version: MATCH_DEFINITION_VERSION,
      seed: 1,
      modeId: 'linear-cp',
      sides,
      participants: [],
      tuning,
      ruleset: linearCpMode.buildRuleset(sides, map, tuning),
      map,
    };

    const { sim } = createMatchSimulation(def);
    for (let i = 0; i < 12; i++) sim.step(DT);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'buzzer' });
  });
});

describe('per-participant army seeding', () => {
  it('routes exactly one participant’s own army, never the opponent’s', () => {
    const def = linearCpMatchDefinition({ seed: 7 });
    const { sim } = createMatchSimulation(def);

    // A grab-all order from participant 'A' should route A's whole army and no
    // enemy dot — proving each seeded dot's owner matches its participant.
    const grabbed = applyMoveOrder(sim.dots, {
      owner: 'A',
      selection: { kind: 'all' },
      path: [{ x: 0, y: 0 }],
    });

    expect(grabbed).toBe(def.tuning.armySize);
  });
});

describe('campaign mission armies at the start', () => {
  it('stand where they muster until the player gives a first order', () => {
    const missions = listScenarios().map(({ id }) => getScenario(id)!).filter((scenario) => {
      const def = scenarioMatchDefinition(scenario, 1, 'medium');
      return createMatchSimulation(def).sim.dots.some((d) => d.side === PLAYER_SIDE && d.entityId === undefined);
    });
    expect(missions.length).toBeGreaterThan(0);
    for (const scenario of missions) {
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 1, 'medium'));
      const army = sim.dots.filter((d) => d.side === PLAYER_SIDE && d.entityId === undefined);
      const start = new Map(army.map((d) => [d.id, { ...d.pos }]));
      for (let t = 0; t < 180; t++) sim.step(DT);
      const drift = Math.max(...army.map((d) => Math.hypot(d.pos.x - start.get(d.id)!.x, d.pos.y - start.get(d.id)!.y)));
      expect({ mission: scenario.id, stood: drift < 1 }).toEqual({ mission: scenario.id, stood: true });
    }
  });
});

describe('cloneMatchDefinition', () => {
  it('produces an independent deep copy: mutating the clone never touches the original', () => {
    const def = linearCpMatchDefinition({ seed: 7 });
    // Snapshot the original's values (at every nesting level) before mutating the
    // clone, so the test proves independence without hardcoding builder defaults.
    const before = {
      seed: def.seed,
      armySize: def.tuning.armySize,
      color: def.sides[0]!.color,
      kind: def.participants[0]!.kind,
    };
    const copy = cloneMatchDefinition(def);

    copy.seed = 999;
    copy.tuning.armySize = 999;
    copy.sides[0]!.color = '#000000';
    copy.participants[0]!.kind = 'ai';

    expect(def.seed).toBe(before.seed);
    expect(def.tuning.armySize).toBe(before.armySize);
    expect(def.sides[0]!.color).toBe(before.color);
    expect(def.participants[0]!.kind).toBe(before.kind);
  });

  it('deep-copies a nested ruleset so mutating the clone never touches the original', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 't',
          when: 'everyTick',
          conditions: [{ kind: 'and', children: [{ kind: 'timerElapsed', ticks: 1 }] }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const def: MatchDefinition = { ...linearCpMatchDefinition({ seed: 7 }), ruleset };

    const copy = cloneMatchDefinition(def);
    const clonedCond = copy.ruleset!.triggers[0]!.conditions[0]!;
    if (clonedCond.kind === 'and') clonedCond.children.push({ kind: 'timerElapsed', ticks: 2 });
    copy.ruleset!.triggers[0]!.id = 'mutated';

    const originalCond = def.ruleset!.triggers[0]!.conditions[0]!;
    expect(def.ruleset!.triggers[0]!.id).toBe('t');
    expect(originalCond.kind === 'and' && originalCond.children).toHaveLength(1);
  });

  it('deep-copies a nested map so mutating the clone never touches the original', () => {
    const map: MapData = {
      version: 1,
      bounds: { width: 100, height: 60 },
      symmetry: 'rot180',
      entities: [createCapturePoint({ id: 'cp-0', pos: vec(50, 30), radius: 8 })],
    };
    const def: MatchDefinition = { ...linearCpMatchDefinition({ seed: 7 }), map };

    const copy = cloneMatchDefinition(def);
    capturePointsOf(copy.map!)[0]!.pos.x = 999;
    copy.map!.bounds.width = 999;
    copy.map!.entities.push(createCapturePoint({ id: 'injected', pos: vec(0, 0) }));

    expect(capturePointsOf(def.map!)[0]!.pos.x).toBe(50);
    expect(def.map!.bounds.width).toBe(100);
    expect(def.map!.entities).toHaveLength(1);
  });

  it('preserves a dropped flag’s field state when cloning a map', () => {
    const dropPos = vec(40, 20);
    const map: MapData = {
      version: 1,
      bounds: { width: 100, height: 60 },
      symmetry: 'none',
      entities: [createFlag({ id: 'flag-A', home: vec(10, 30), side: 'A', dropped: dropPos })],
    };
    const def: MatchDefinition = { ...linearCpMatchDefinition({ seed: 7 }), map };

    const clonedFlag = flagsOf(cloneMatchDefinition(def).map!)[0]!;

    // The clone keeps the flag dropped in the field (armed timer, at the drop
    // position), not reset to its home resting state.
    expect(clonedFlag.pos).toEqual(dropPos);
    expect(clonedFlag.returnTimer).toBeGreaterThan(0);
  });
});

describe('createMatchSimulation unit placement', () => {
  const DT_LOCAL = 1 / 60;

  function defWithUnits(entities: Entity[]): MatchDefinition {
    return {
      version: MATCH_DEFINITION_VERSION,
      seed: 1,
      modeId: 'linear-cp',
      sides: [{ id: 'A', color: '#000000' }, { id: 'B', color: '#111111' }],
      participants: [{ id: 'A', side: 'A', kind: 'human' }],
      tuning: { ...DEFAULT_TUNING, armySize: 0, reinforcementPool: 0 },
      map: { version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities },
    };
  }

  it('seeds a civilian dot at a `unit` entity’s position, side and role', () => {
    const def = defWithUnits([
      { kind: 'unit', id: 'civ1', pos: vec(50, 50), side: NEUTRAL_SIDE, role: 'civilian' },
    ]);

    const { sim } = createMatchSimulation(def);

    const civ = sim.dots.find((d) => d.role === 'civilian');
    expect(civ).toBeDefined();
    expect(civ!.side).toBe(NEUTRAL_SIDE);
    expect(civ!.pos).toEqual({ x: 50, y: 50 });
  });

  it('seeds an authored wild unit as an animal that bolts from the player’s dots, from a copied definition too', () => {
    const parsed = parseMapData(
      JSON.stringify({
        version: 1,
        bounds: { width: 100, height: 100 },
        symmetry: 'none',
        entities: [
          { kind: 'unit', id: 'deer', pos: { x: 50, y: 50 }, side: 'wild', wild: true },
          { kind: 'unit', id: 'hunter', pos: { x: 50 - WILD_FLEE_RADIUS / 2, y: 50 }, side: 'A' },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const def: MatchDefinition = { ...defWithUnits([]), map: parsed.map };

    for (const played of [def, cloneMatchDefinition(def)]) {
      const { sim } = createMatchSimulation(played);
      for (let i = 0; i < 60; i++) sim.step(DT_LOCAL);

      const deer = sim.dots.find((d) => d.entityId === 'deer')!;
      expect(deer.pos.x).toBeGreaterThan(55);
    }
  });

  it('seeds an authored wounded civilian that walks slower than a soldier, from a copied definition too', () => {
    const parsed = parseMapData(
      JSON.stringify({
        version: 1,
        bounds: { width: 100, height: 100 },
        symmetry: 'none',
        entities: [
          { kind: 'unit', id: 'stretcher', pos: { x: 10, y: 40 }, side: 'A', role: 'civilian', wounded: true },
          { kind: 'unit', id: 'soldier', pos: { x: 10, y: 60 }, side: 'A' },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const def: MatchDefinition = { ...defWithUnits([]), map: parsed.map };

    for (const [label, played] of [['authored', def], ['copied', cloneMatchDefinition(def)]] as const) {
      const { sim } = createMatchSimulation(played);
      const id = (entityId: string) => sim.dots.find((d) => d.entityId === entityId)!.id;
      applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [id('stretcher')] }, path: [vec(90, 40)] });
      applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [id('soldier')] }, path: [vec(90, 60)] });
      for (let i = 0; i < 60 * 3; i++) sim.step(DT_LOCAL);
      const gone = (entityId: string) => sim.dots.find((d) => d.entityId === entityId)!.pos.x - 10;

      expect(gone('stretcher'), label).toBeGreaterThan(0);
      expect(gone('stretcher'), label).toBeLessThan(gone('soldier'));
    }
  });

  it('seeds an authored animal at its own share of the pace, from a copied definition too', () => {
    const parsed = parseMapData(
      JSON.stringify({
        version: 1,
        bounds: { width: 200, height: 100 },
        symmetry: 'none',
        entities: [
          { kind: 'unit', id: 'cow', pos: { x: 50, y: 30 }, side: 'wild', wild: true, speed: 0.5 },
          { kind: 'unit', id: 'deer', pos: { x: 50, y: 70 }, side: 'wild', wild: true },
          { kind: 'unit', id: 'drover', pos: { x: 50 - WILD_FLEE_RADIUS / 2, y: 30 }, side: 'A' },
          { kind: 'unit', id: 'hunter', pos: { x: 50 - WILD_FLEE_RADIUS / 2, y: 70 }, side: 'A' },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const def: MatchDefinition = { ...defWithUnits([]), map: parsed.map };

    for (const [label, played] of [['authored', def], ['copied', cloneMatchDefinition(def)]] as const) {
      const { sim } = createMatchSimulation(played);
      const x = (entityId: string) => sim.dots.find((d) => d.entityId === entityId)!.pos.x;
      for (let i = 0; i < 20; i++) sim.step(DT_LOCAL);
      const from = { cow: x('cow'), deer: x('deer') };
      for (let i = 0; i < 20; i++) sim.step(DT_LOCAL);

      expect((x('cow') - from.cow) / (x('deer') - from.deer), label).toBeGreaterThan(0.4);
      expect((x('cow') - from.cow) / (x('deer') - from.deer), label).toBeLessThan(0.6);
    }
  });

  it('seeds an authored animal with its own health, which outlasts a deer under the same blows, from a copied definition too', () => {
    // An animal standing at bay in a pen too small to run in, a raider pressing it.
    const pen = (animal: Record<string, unknown>): MatchDefinition => {
      const parsed = parseMapData(
        JSON.stringify({
          version: 1,
          bounds: { width: 8, height: 8 },
          symmetry: 'none',
          entities: [
            { kind: 'unit', id: 'animal', pos: { x: 2, y: 2 }, side: 'wild', wild: true, ...animal },
            { kind: 'unit', id: 'raider', pos: { x: 6, y: 6 }, side: 'B' },
          ],
        }),
      );
      if (!parsed.ok) throw new Error(parsed.reason);
      return { ...defWithUnits([]), map: parsed.map };
    };
    /** Ticks the animal stands under the raider's blows, up to `cap`. */
    const outlasts = (played: MatchDefinition, cap: number): number => {
      const { sim } = createMatchSimulation(played);
      const raider = sim.dots.find((d) => d.entityId === 'raider')!.id;
      applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'ids', ids: [raider] }, path: [vec(2, 2)] });
      let t = 0;
      for (; t < cap && sim.dots.some((d) => d.entityId === 'animal'); t++) sim.step(DT_LOCAL);
      return t;
    };

    const deer = outlasts(pen({}), 60 * 3);
    expect(deer).toBeLessThan(60 * 3);
    for (const [label, played] of [['authored', pen({ hp: 2 })], ['copied', cloneMatchDefinition(pen({ hp: 2 }))]] as const) {
      expect(outlasts(played, 60 * 3), label).toBeGreaterThan(deer + 30);
    }
  });

  it('seeds an authored guard that holds its post against its owner’s orders and closes on a foe, from a copied definition too', () => {
    const parsed = parseMapData(
      JSON.stringify({
        version: 1,
        bounds: { width: 100, height: 100 },
        symmetry: 'none',
        entities: [
          { kind: 'unit', id: 'sentry', pos: { x: 50, y: 50 }, side: 'B', guard: 12 },
          { kind: 'unit', id: 'scout', pos: { x: 58, y: 50 }, side: 'A', role: 'civilian' },
        ],
      }),
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const def: MatchDefinition = { ...defWithUnits([]), map: parsed.map };

    for (const [label, played] of [['authored', def], ['copied', cloneMatchDefinition(def)]] as const) {
      const { sim } = createMatchSimulation(played);
      const grabbed = applyMoveOrder(sim.dots, { owner: 'B', selection: { kind: 'all' }, path: [vec(10, 10)] });
      let furthest = 0;
      for (let i = 0; i < 60 * 12; i++) {
        sim.step(DT_LOCAL);
        const sentry = sim.dots.find((d) => d.entityId === 'sentry')!;
        furthest = Math.max(furthest, Math.hypot(sentry.pos.x - 50, sentry.pos.y - 50));
      }

      expect(grabbed, label).toBe(0);
      expect(furthest, label).toBeGreaterThan(2);
      expect(sim.dots.some((d) => d.entityId === 'scout'), label).toBe(false);
      const sentry = sim.dots.find((d) => d.entityId === 'sentry')!;
      expect(Math.hypot(sentry.pos.x - 50, sentry.pos.y - 50), label).toBeLessThan(0.5);
    }
  });

  it('places a scripted civilian the player cannot order, that walks its authored path', () => {
    const def = defWithUnits([
      { kind: 'unit', id: 'civ1', pos: vec(10, 50), side: 'A', role: 'civilian', owner: 'script', path: [vec(90, 50)] },
    ]);

    const { sim } = createMatchSimulation(def);
    const civ = sim.dots.find((d) => d.role === 'civilian')!;
    const before = civ.target ? { ...civ.target } : null;

    // A player ('A') selection over the civilian grabs nothing: a scripted unit
    // owned by a non-player controller cannot be commanded.
    const grabbed = applyMoveOrder(
      sim.dots,
      { owner: 'A', selection: { kind: 'radius', center: vec(10, 50), radius: 5 }, path: [vec(10, 90)] },
    );
    expect(grabbed).toBe(0);
    expect(civ.target).toEqual(before);

    const startX = civ.pos.x;
    for (let i = 0; i < 120; i++) sim.step(DT_LOCAL);

    // It followed its authored route toward (90, 50).
    expect(civ.pos.x).toBeGreaterThan(startX);
  });

  it('resolves a mission objective that references an authored unit by its entity id', () => {
    const lose: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'vip-lost',
          when: 'everyTick',
          conditions: [{ kind: 'entityDestroyed', entityId: 'vip' }],
          effects: [{ kind: 'declareVictory', side: 'B', reason: 'vipLost' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const def: MatchDefinition = {
      ...defWithUnits([
        { kind: 'unit', id: 'vip', pos: vec(50, 50), side: 'A', role: 'civilian' },
        { kind: 'unit', id: 'raider', pos: vec(52, 50), side: 'B', role: 'combatant' },
      ]),
      ruleset: lose,
    };

    const { sim } = createMatchSimulation(def);
    sim.step(DT_LOCAL);
    expect(sim.getMatchResult()).toBeNull();
    for (let i = 0; i < 60 * 30 && sim.getMatchResult() === null; i++) sim.step(DT_LOCAL);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'vipLost' });
  });
});

describe('createMatchSimulation asymmetric forces', () => {
  function asymmetricDef(tuning: Tuning): MatchDefinition {
    return {
      version: MATCH_DEFINITION_VERSION,
      seed: 1,
      modeId: 'linear-cp',
      sides: [{ id: 'A', color: '#000000' }, { id: 'B', color: '#111111' }],
      participants: [
        { id: 'A', side: 'A', kind: 'human' },
        { id: 'B', side: 'B', kind: 'ai' },
      ],
      tuning,
      map: {
        version: 1,
        bounds: { width: 200, height: 100 },
        symmetry: 'none',
        entities: [
          { kind: 'spawnZone', id: 'spawn-A', pos: vec(30, 50), radius: 10, side: 'A' },
          { kind: 'spawnZone', id: 'spawn-B', pos: vec(170, 50), radius: 10, side: 'B' },
        ],
      },
    };
  }

  it('seeds each side its own army size and reinforcement pool', () => {
    const def = asymmetricDef({
      ...DEFAULT_TUNING,
      armySize: 10,
      reinforcementPool: 20,
      sideForces: { A: { armySize: 4, reinforcementPool: 0 }, B: { reinforcementPool: 200 } },
    });

    const { sim } = createMatchSimulation(def);

    expect(sim.dots.filter((d) => d.side === 'A')).toHaveLength(4);
    expect(sim.dots.filter((d) => d.side === 'B')).toHaveLength(10);
    expect(sim.getPool('A')).toBe(0);
    expect(sim.getPool('B')).toBe(200);
  });

  it('keeps a cloned definition’s per-side forces independent of the original', () => {
    const def = asymmetricDef({ ...DEFAULT_TUNING, sideForces: { A: { armySize: 4 } } });

    const copy = cloneMatchDefinition(def);
    copy.tuning.sideForces!.A!.armySize = 99;

    expect(def.tuning.sideForces!.A!.armySize).toBe(4);
  });
});
