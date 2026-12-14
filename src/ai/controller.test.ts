import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import type { SideId } from '../core/matchdef';
import { capturePointObjectives } from '../core/objective';
import { Simulation } from '../core/simulation';
import { generateLayout } from '../core/terrain';
import { distance, vec } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { MoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { AiController } from './controller';
import { SinglePlayerDriver } from './driver';
import type { AiDecisionTrace } from './log';
import { buildBoardView } from './view';
import type { BoardView, DotView, PointView } from './view';

const DT = 1 / 60;

function dot(id: number, team: SideId, x: number, y: number, hp = 7): DotView {
  return { id, team, pos: { x, y }, hp, vel: { x: 0, y: 0 }, target: null, waypoints: [], arrived: false };
}
function point(x: number, owner: SideId | null): PointView {
  return { pos: { x, y: 0 }, radius: 8, owner, capturingSide: null, captureProgress: 0 };
}
function view(dots: DotView[], points: PointView[], overrides: Partial<BoardView> = {}): BoardView {
  return {
    dots,
    capturePoints: points,
    pool: { A: 0, B: 0 },
    spawn: { A: { x: 0, y: 0 }, B: { x: 170, y: 0 } },
    pendingRespawns: { A: 0, B: 0 },
    elapsed: 0,
    timeLimit: Infinity,
    bounds: { width: 200, height: 40 },
    obstacles: [],
    navGrid: null,
    ...overrides,
  };
}

/** `count` dots of `team` in a compact grid (5 wide, 2.2 apart) centred on (cx, cy), ids from `firstId`. */
function grid(firstId: number, team: SideId, count: number, cx: number, cy = 0, hp = 7): DotView[] {
  const out: DotView[] = [];
  for (let i = 0; i < count; i++) {
    const col = i % 5;
    const row = Math.floor(i / 5);
    out.push(dot(firstId + i, team, cx + (col - 2) * 2.2, cy + (row - 2) * 2.2, hp));
  }
  return out;
}

/** The five-point lane: x = 0, 40, 80, 120, 160. */
function lane(owners: readonly (SideId | null)[]): PointView[] {
  return owners.map((owner, k) => point(k * 40, owner));
}

function endpoint(order: MoveOrder): Vec2 {
  return order.path[order.path.length - 1]!;
}
function idsOf(order: MoveOrder): number[] {
  return order.selection.kind === 'ids' ? order.selection.ids : [];
}
/** Orders whose final destination is the point at `x`. */
function ordersTo(orders: readonly MoveOrder[], x: number): MoveOrder[] {
  return orders.filter((o) => Math.abs(endpoint(o).x - x) < 0.01 && Math.abs(endpoint(o).y) < 0.01);
}
function idsTo(orders: readonly MoveOrder[], x: number): number[] {
  return ordersTo(orders, x).flatMap(idsOf).sort((a, b) => a - b);
}

describe('AiController staffing (freeze guard)', () => {
  it('assigns every living dot to a goal each cycle while an unowned front exists', () => {
    const traces: AiDecisionTrace[] = [];
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard', onDecision: (t) => traces.push(t) });
    const bDots = Array.from({ length: 8 }, (_, i) => dot(i + 1, 'B', 78, (i - 4) * 2));
    const points = [point(0, 'A'), point(40, null), point(80, 'B')];

    ai.decide(view(bDots, points));

    const last = traces.at(-1)!;
    expect(last.front).toBeGreaterThanOrEqual(0); // an unowned front exists
    const assigned = last.goals.reduce((n, g) => n + g.assigned, 0);
    expect(assigned).toBe(bDots.length); // no dot left free/idle
  });
});

describe('AiController watchdog', () => {
  it('re-issues a stalled squad order though its goal and roster are unchanged', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'easy' });
    // B dots parked on their home point (x=79), far from the contestable front (x=40).
    const bDots = [dot(1, 'B', 79, 0), dot(2, 'B', 79, 3)];
    const points = [point(0, 'A'), point(40, null), point(80, 'B')];
    const board = view(bDots, points);

    const first = ai.decide(board);
    expect(first.length).toBeGreaterThan(0); // a fresh goal issues an order
    // The dots have not moved (zero velocity, identical board): the movement watchdog
    // must force a fresh order rather than assume they are en route.
    const second = ai.decide(board);
    expect(second.length).toBeGreaterThan(0);
  });
});

describe('AiController posture: massing before committing', () => {
  // B owns MID and its side; its front is P1 (x=40) and its anchor is MID (x=80).
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];

  it('holds its whole force at the anchor rather than attacking a superior force on the front', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 24, 40)], lane(owners));

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual([]); // nobody is sent into the 24-dot mass
    expect(idsTo(orders, 80)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1)); // everyone rallies at the anchor
  });

  it('launches the whole gathered force as one wave once it outweighs the opposition', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 4, 40)], lane(owners));

    const orders = ai.decide(board);

    // One wave, not a stream of squads: at most its two pincer halves.
    expect(ordersTo(orders, 40).length).toBeLessThanOrEqual(2);
    expect(idsTo(orders, 40)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('leaves stragglers that have not reached the anchor on the rally when a wave launches', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const gathered = grid(1, 'B', 10, 80);
    const stragglers = grid(11, 'B', 4, 160); // still back at the base
    const board = view([...gathered, ...stragglers, ...grid(101, 'A', 5, 40)], lane(owners));

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual(gathered.map((d) => d.id));
    expect(idsTo(orders, 80)).toEqual(stragglers.map((d) => d.id));
  });

  it('rushes an unguarded objective with everyone instead of gathering first', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    // Neutral MID, nobody near it; B's dots are back at the base, not at the anchor (P3).
    const board = view([...grid(1, 'B', 12, 160), ...grid(101, 'A', 24, 0)], lane(['A', 'A', null, 'B', 'B']));

    const orders = ai.decide(board);

    expect(idsTo(orders, 80)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(idsTo(orders, 120)).toEqual([]);
  });

  it('keeps a garrison sized to the threat on the anchor when it launches', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const mine = grid(1, 'B', 12, 80);
    const onFront = grid(101, 'A', 4, 40);
    // A six-dot foe detachment behind MID, about halfway out from its rim: roughly three dots' worth of threat.
    const bearingOnAnchor = grid(201, 'A', 6, 100);
    const board = view([...mine, ...onFront, ...bearingOnAnchor], lane(owners));

    const orders = ai.decide(board);

    const wave = idsTo(orders, 40);
    const garrison = idsTo(orders, 80);
    expect(wave.length).toBeGreaterThanOrEqual(8); // a real wave goes: a detachment near the anchor sizes a garrison, never a hold
    expect(garrison.length).toBeGreaterThanOrEqual(3); // enough to meet the threat, not a token
    expect([...wave, ...garrison].sort((a, b) => a - b)).toEqual(mine.map((d) => d.id));
  });
});

describe('AiController posture: pressing when the campaign favours it', () => {
  // B owns MID and its side; its front is P1 (x=40) and its anchor is MID (x=80).
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];
  const everyone = Array.from({ length: 12 }, (_, i) => i + 1);

  it('launches at a local disadvantage when it leads in reserves', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    // Twelve against fourteen on the point, but the foe has nothing left behind them.
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 14, 40)], lane(owners), { pool: { A: 0, B: 30 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual(everyone);
  });

  it('holds at local parity when it trails in reserves and leads on points', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 12, 40)], lane(owners), { pool: { A: 30, B: 0 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual([]);
    expect(idsTo(orders, 80)).toEqual(everyone);
  });

  it('presses a clearly superior local force however far it trails in reserves', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 5, 40)], lane(owners), { pool: { A: 30, B: 0 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual(everyone);
  });

  it('will not press a far larger force however deep its own reserves', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 26, 40)], lane(owners), { pool: { A: 0, B: 60 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual([]);
    expect(idsTo(orders, 80)).toEqual(everyone);
  });

  it('sends no token wave when the garrison takes nearly everyone', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    // Twenty foes massed just beside the anchor, off the lane; the front itself is empty.
    const beside = grid(201, 'A', 20, 80, -14);
    const orders = ai.decide(view([...grid(1, 'B', 12, 80), ...beside], lane(owners)));

    expect(idsTo(orders, 40)).toEqual([]); // the one dot left over does not trickle out
    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(everyone); // everyone stays together at the anchor
  });

  it('sizes the garrison to the threat beside its anchor, not to the foe it is about to attack', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    // Four on the point and six in the corridor ahead of the anchor: all of it is the wave's opposition.
    const board = view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 4, 40), ...grid(201, 'A', 6, 66)], lane(owners));

    const orders = ai.decide(board);

    expect(idsTo(orders, 40)).toEqual(everyone); // nobody is held back for foes the wave will meet anyway
  });

  it('still sends a force too small for a wave when that force is all it has', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const orders = ai.decide(view(grid(1, 'B', 2, 80), lane(owners)));

    expect(idsTo(orders, 40)).toEqual([1, 2]);
  });

  it('closes its rally on a foe standing inside its own anchor instead of sharing the point with it', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const mine = grid(1, 'B', 12, 84); // gathered on the anchor, on its own side of the centre
    // Three intruders on the far side of the arena, six from its centre and out of every B dot's lunge reach.
    const inside = [dot(201, 'A', 74, 0), dot(202, 'A', 74, 2.2), dot(203, 'A', 74, -2.2)];
    const orders = ai.decide(view([...mine, ...inside, ...grid(101, 'A', 24, 40)], lane(owners)));

    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(everyone);
    const p = endpoint(orders[0]!);
    const nearest = Math.min(...inside.map((d) => distance(d.pos, p)));
    expect(nearest).toBeGreaterThan(2); // stands off the nearest intruder...
    expect(nearest).toBeLessThanOrEqual(4.5); // ...close enough that the front column meets it (the centre is six away)
  });

  it('measures its rally from the dots at the anchor, not from respawns still walking in', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const home = grid(1, 'B', 6, 76); // the garrison, on the objective side of the anchor's centre
    const walking = grid(7, 'B', 6, 170); // respawns still marching in from the base
    // Three intruders inside the arena between the garrison and its base, out of lunge reach.
    const inside = [dot(201, 'A', 86, 0), dot(202, 'A', 86, 2.2), dot(203, 'A', 86, -2.2)];
    const orders = ai.decide(view([...home, ...walking, ...inside, ...grid(101, 'A', 24, 40)], lane(owners)));

    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(everyone);
    const p = endpoint(orders[0]!);
    const nearest = Math.min(...inside.map((d) => distance(d.pos, p)));
    expect(nearest).toBeGreaterThan(2);
    expect(nearest).toBeLessThanOrEqual(4.5);
    expect(p.x).toBeLessThan(86); // on the garrison's side of the intruders, not beyond them toward the respawns
  });
});

describe('AiController closed loop: pressing a full-strength army holding the next point', () => {
  /** Flat lane 50 apart; A holds P1 with 12 dots that lunge at anything in reach; B (AI) has 12 at MID. Even reserves. */
  function build(): { sim: Simulation; driver: SinglePlayerDriver } {
    const points = (['A', 'A', 'B', 'B', 'B'] as const).map((owner, k) => ({ pos: vec(k * 50, 0), radius: 10, owner }));
    const sim = new Simulation({
      capturePoints: points,
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
      timeLimit: 600,
    });
    let next = 1;
    for (const [team, cx] of [['A', 50], ['B', 100]] as const) {
      for (let i = 0; i < 12; i++) {
        const col = i % 5;
        const row = Math.floor(i / 5);
        const pos = vec(cx + (col - 2) * 2.2, (row - 2) * 2.2);
        sim.addDot(createDot({ id: next++, side: team, pos, target: team === 'A' ? pos : null }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' });
    const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
    return { sim, driver };
  }

  it('attacks rather than sitting out the clock, and takes the point', () => {
    const { sim, driver } = build();

    for (let t = 0; t < 7200 && sim.capturePoints[1]!.owner !== 'B'; t++) driver.runFrame(sim, DT, 1);

    expect(sim.capturePoints[1]!.owner).toBe('B');
  });
});

describe('AiController posture: sustaining and abandoning a strike', () => {
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];

  function launch(ai: AiController, foeOnFront = 4): void {
    const orders = ai.decide(view([...grid(1, 'B', 12, 80), ...grid(101, 'A', foeOnFront, 40)], lane(owners)));
    expect(idsTo(orders, 40)).toHaveLength(12); // precondition: the wave launched
  }

  it('sends a fresh respawn to the rally point, never into the fight', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    const respawn = dot(99, 'B', 170, 0);
    const orders = ai.decide(
      view([...grid(1, 'B', 12, 60), ...grid(101, 'A', 4, 40), respawn], lane(owners), { elapsed: 1 }),
    );

    expect(idsTo(orders, 80)).toContain(99);
    expect(idsTo(orders, 40)).not.toContain(99);
  });

  it('pulls a losing wave back to the anchor to recover', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // Ten seconds on: three battered survivors (still above the rotate-out health) on the point face ten fresh defenders.
    const survivors = [dot(1, 'B', 40, 0, 5), dot(2, 'B', 42, 2, 5), dot(3, 'B', 38, -2, 5)];
    const orders = ai.decide(view([...survivors, ...grid(101, 'A', 10, 40)], lane(owners), { elapsed: 10 }));

    expect(idsTo(orders, 80)).toEqual([1, 2, 3]);
    expect(idsTo(orders, 40)).toEqual([]);
  });

  it('does not abandon a wave over a dip that stays inside the band', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai, 6);

    // Two dots lost, the defenders reinforced to twelve: worse odds, but still a fight worth finishing.
    const strike = grid(1, 'B', 10, 40);
    const orders = ai.decide(view([...strike, ...grid(101, 'A', 12, 40)], lane(owners), { elapsed: 10 }));

    expect(idsTo(orders, 80)).toEqual([]);
    // The thinned roster is re-committed onto the point (closing on the defenders inside it).
    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(strike.map((d) => d.id));
    expect(Math.hypot(endpoint(orders[0]!).x - 40, endpoint(orders[0]!).y)).toBeLessThanOrEqual(8);
  });

  it('fights on at odds it would abandon at an even campaign when it leads in reserves', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // Six survivors on the point face twelve fresh defenders — half the local odds — but the foe has nothing behind them.
    const survivors = grid(1, 'B', 6, 40);
    const board = view([...survivors, ...grid(101, 'A', 12, 40)], lane(owners), { elapsed: 10, pool: { A: 0, B: 30 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 80)).toEqual([]);
    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(survivors.map((d) => d.id));
  });

  it('abandons those same odds when reserves are even', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    const survivors = grid(1, 'B', 6, 40);
    const board = view([...survivors, ...grid(101, 'A', 12, 40)], lane(owners), { elapsed: 10, pool: { A: 30, B: 30 } });

    const orders = ai.decide(board);

    expect(idsTo(orders, 80)).toEqual(survivors.map((d) => d.id));
  });

  it('sweeps defenders left standing on the objective instead of idling beside them', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // The wave stands on the point; two defenders survive inside the arena, out of lunge reach.
    const strike = grid(1, 'B', 12, 40);
    const survivors = [dot(101, 'A', 46, 4), dot(102, 'A', 33, -5)];
    const orders = ai.decide(view([...strike, ...survivors], lane(owners), { elapsed: 10 }));

    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(strike.map((d) => d.id));
    // Closes on the nearest survivor: its front lands in contact, its centre stands just off the foe.
    const reach = distance(endpoint(orders[0]!), { x: 46, y: 4 });
    expect(reach).toBeGreaterThan(2);
    expect(reach).toBeLessThanOrEqual(4.5);
  });

  it("closes on a held objective to the defenders' near edge rather than into their midst", () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // The wave is two radii out; twelve defenders hold the point in a block spanning x 35.6–44.4.
    const wave = grid(1, 'B', 12, 56);
    const defenders = grid(101, 'A', 12, 40);
    const orders = ai.decide(view([...wave, ...defenders], lane(owners), { elapsed: 1 }));

    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(wave.map((d) => d.id));
    const p = endpoint(orders[0]!);
    expect(p.x).toBeGreaterThan(45); // short of the block, on the wave's side of it...
    expect(p.x).toBeLessThan(52); // ...but close enough that the front column meets it
    for (const d of defenders) expect(distance(d.pos, p)).toBeGreaterThanOrEqual(3);
  });

  it('recalls the wave when the anchor is about to fall and the wave is not on the objective', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // The wave is halfway out; an eight-dot enemy detachment has walked onto the undefended anchor.
    const strike = grid(1, 'B', 12, 60);
    const raiders = grid(201, 'A', 8, 80);
    const orders = ai.decide(view([...strike, ...grid(101, 'A', 4, 40), ...raiders], lane(owners), { elapsed: 10 }));

    expect(idsTo(orders, 40)).toEqual([]);
    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(strike.map((d) => d.id));
    // Home to the anchor, closing on the detachment standing on it rather than on the centre behind them.
    const nearest = Math.min(...raiders.map((d) => distance(d.pos, endpoint(orders[0]!))));
    expect(nearest).toBeGreaterThan(2);
    expect(nearest).toBeLessThanOrEqual(4.5);
  });
});

describe('AiController posture: wounded rotation', () => {
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];
  const everyone = Array.from({ length: 12 }, (_, i) => i + 1);

  /** A 12-dot wave launches from the anchor (x=80) at four foes on the front (x=40). */
  function launch(ai: AiController): void {
    const orders = ai.decide(view([...grid(1, 'B', 12, 80), ...grid(101, 'A', 4, 40)], lane(owners)));
    expect(idsTo(orders, 40)).toHaveLength(12);
  }

  /** The wave on the point, its line meeting four defenders at x≈40; dot 1 stands on that line at `dot1Hp`. */
  function brawl(dot1Hp: number): DotView[] {
    const wave = grid(1, 'B', 12, 44); // dot 1 at (39.6, -4.4)
    wave[0]!.hp = dot1Hp;
    const foes = grid(101, 'A', 4, 36); // the nearest at (38.2, -4.4), in contact with dot 1
    return [...wave, ...foes];
  }

  function minFoeDistance(p: Vec2, dots: readonly DotView[]): number {
    return Math.min(...dots.filter((d) => d.team === 'A').map((d) => distance(d.pos, p)));
  }

  /** Runs the brawl cycle and returns where dot 1 was sent to recover. */
  function pullOut(ai: AiController): Vec2 {
    const orders = ai.decide(view(brawl(3), lane(owners), { elapsed: 2 }));
    const recover = orders.find((o) => idsOf(o).includes(1));
    expect(recover).toBeDefined();
    expect(idsOf(recover!)).toEqual([1]); // precondition: dot 1 was pulled out alone
    return endpoint(recover!);
  }

  it("pulls a wounded dot in a foe's reach out of the wave to heal behind the line", () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);
    const dots = brawl(3);

    const orders = ai.decide(view(dots, lane(owners), { elapsed: 2 }));

    const recover = orders.find((o) => idsOf(o).includes(1));
    expect(recover).toBeDefined();
    expect(idsOf(recover!)).toEqual([1]);
    const p = endpoint(recover!);
    expect(p.x).toBeGreaterThan(44 + 10); // behind the wave, toward B's base...
    expect(p.x).toBeLessThan(44 + 24); // ...but close enough to rejoin, not sent home to the anchor
    expect(minFoeDistance(p, dots)).toBeGreaterThanOrEqual(8);
    for (const o of orders) if (o !== recover) expect(idsOf(o)).not.toContain(1);
  });

  it('leaves a wounded dot with no foe in reach where it stands, in its squad', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const mine = grid(1, 'B', 12, 80);
    mine[0]!.hp = 3;

    const orders = ai.decide(view([...mine, ...grid(101, 'A', 24, 40)], lane(owners)));

    expect(orders).toHaveLength(1);
    expect(idsTo(orders, 80)).toEqual(everyone);
  });

  it('returns a recovered dot to its wave once it has healed', () => {
    const traces: AiDecisionTrace[] = [];
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard', onDecision: (t) => traces.push(t) });
    launch(ai);
    const at = pullOut(ai);

    const dots = brawl(6.5);
    dots[0]!.pos = { x: at.x, y: at.y };
    const orders = ai.decide(view(dots, lane(owners), { elapsed: 14 }));

    const withOne = orders.find((o) => idsOf(o).includes(1));
    expect(withOne).toBeDefined();
    expect(idsOf(withOne!)).toEqual(everyone);
    expect(traces.at(-1)!.recovering).toBe(0);
  });

  it('keeps a dot recovering until it is healed, even once no foe is near it', () => {
    const traces: AiDecisionTrace[] = [];
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard', onDecision: (t) => traces.push(t) });
    launch(ai);
    const at = pullOut(ai);

    const dots = brawl(5);
    dots[0]!.pos = { x: at.x, y: at.y };
    ai.decide(view(dots, lane(owners), { elapsed: 8 }));

    const last = traces.at(-1)!;
    expect(last.recovering).toBe(1);
    expect(last.goals.find((g) => g.kind === 'recover')?.assigned).toBe(1);
    expect(last.goals.find((g) => g.kind === 'attack')?.assigned).toBe(11);
  });

  it('holds the recover point while no foe closes on it, though the line sways', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);
    const at = pullOut(ai);

    // The whole line has shifted three units forward; dot 1 is still healing where it was sent.
    const wave = grid(1, 'B', 12, 41);
    wave[0]!.hp = 5;
    wave[0]!.pos = { x: at.x, y: at.y };
    const orders = ai.decide(view([...wave, ...grid(101, 'A', 4, 33)], lane(owners), { elapsed: 8 }));

    expect(orders.some((o) => idsOf(o).includes(1))).toBe(false); // no fresh order: the healing spot stands
    expect(orders.some((o) => idsOf(o).includes(2))).toBe(true); // while the wave itself was re-aimed
  });

  it('moves the recover point back behind a line that has fallen back past it', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);
    const at = pullOut(ai);

    // The wave has pulled back thirty units, well behind the healing spot; dot 1 is still on it.
    const wave = grid(1, 'B', 12, 74);
    wave[0]!.hp = 5;
    wave[0]!.pos = { x: at.x, y: at.y };
    const orders = ai.decide(view([...wave, ...grid(101, 'A', 4, 36)], lane(owners), { elapsed: 8 }));

    const recover = orders.find((o) => idsOf(o).includes(1));
    expect(recover).toBeDefined();
    expect(idsOf(recover!)).toEqual([1]);
    expect(endpoint(recover!).x).toBeGreaterThan(74); // behind the line again, not stranded in front of it
  });

  it('ends a strike whose every member is recovering', () => {
    const traces: AiDecisionTrace[] = [];
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);

    // Every dot of the wave is hurt and in contact with the defenders.
    const wave = grid(1, 'B', 12, 40, 0, 3);
    ai.decide(view([...wave, ...grid(101, 'A', 4, 40)], lane(owners), { elapsed: 2 }));
    const traced = new AiController('B', { cadence: 1, difficulty: 'hard', onDecision: (t) => traces.push(t) });
    launch(traced);
    traced.decide(view([...wave, ...grid(101, 'A', 4, 40)], lane(owners), { elapsed: 2 }));

    const last = traces.at(-1)!;
    expect(last.recovering).toBe(12);
    expect(last.posture).toBe('rally'); // nobody is on the objective: the wave is over
  });

  it('moves the recover point further back when a foe closes on it', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    launch(ai);
    const at = pullOut(ai);

    const dots = brawl(4);
    dots[0]!.pos = { x: at.x, y: at.y };
    dots.push(dot(201, 'A', at.x - 3, at.y)); // a foe walks up to the healing spot
    const orders = ai.decide(view(dots, lane(owners), { elapsed: 8 }));

    const recover = orders.find((o) => idsOf(o).includes(1));
    expect(recover).toBeDefined();
    expect(idsOf(recover!)).toEqual([1]);
    expect(endpoint(recover!).x).toBeGreaterThan(at.x);
    expect(minFoeDistance(endpoint(recover!), dots)).toBeGreaterThanOrEqual(8);
  });

  it('does not launch recovering dots with a wave, even a rush', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    // The anchor is raided: dots 1 and 2 are hurt and in contact with the raiders; the front is held in force.
    const mine = grid(1, 'B', 12, 80);
    mine[0]!.hp = 3;
    mine[1]!.hp = 3;
    const raiders = grid(201, 'A', 6, 72);
    const first = ai.decide(view([...mine, ...raiders, ...grid(101, 'A', 24, 40)], lane(owners)));
    const pulled = first.find((o) => idsOf(o).includes(1));
    expect(pulled).toBeDefined();
    expect(idsOf(pulled!)).toEqual([1, 2]);
    const at = endpoint(pulled!);

    // The raiders are dead and the foe army sits at its base: the front is empty, so the wave rushes.
    const later = grid(1, 'B', 12, 80);
    later[0]!.hp = 4;
    later[0]!.pos = { x: at.x, y: at.y };
    later[1]!.hp = 4;
    later[1]!.pos = { x: at.x + 2.2, y: at.y };
    const orders = ai.decide(view([...later, ...grid(101, 'A', 24, 0)], lane(owners), { elapsed: 5 }));

    expect(idsTo(orders, 40)).toEqual(everyone.slice(2));
  });

});

describe('AiController posture: the clock', () => {
  // A leads 3–2 and holds MID with its whole army; B's front is MID and its anchor is P3.
  const owners: (SideId | null)[] = ['A', 'A', 'A', 'B', 'B'];

  it('goes all-in when trailing in the final seconds', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 120), ...grid(101, 'A', 24, 80)], lane(owners), {
      elapsed: 540,
      timeLimit: 600,
    });

    const orders = ai.decide(board);

    expect(idsTo(orders, 80)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });

  it('still masses rather than charging a superior force when plenty of time remains', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const board = view([...grid(1, 'B', 12, 120), ...grid(101, 'A', 24, 80)], lane(owners), {
      elapsed: 100,
      timeLimit: 600,
    });

    const orders = ai.decide(board);

    expect(idsTo(orders, 80)).toEqual([]);
    expect(idsTo(orders, 120)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  });
});

describe('AiController closed loop vs a camper (the feeding regression)', () => {
  /** Flat five-point lane 50 apart; A camps 24 dots on its own front point, B (AI) holds MID with 12 + a pool. */
  function build(): { sim: Simulation; driver: SinglePlayerDriver } {
    const points = (['A', 'A', 'B', 'B', 'B'] as const).map((owner, k) => ({ pos: vec(k * 50, 0), radius: 10, owner }));
    const sim = new Simulation({
      capturePoints: points,
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
      timeLimit: 600,
    });
    let next = 1;
    for (const [team, cx, count] of [['A', 50, 24], ['B', 100, 12]] as const) {
      for (let i = 0; i < count; i++) {
        const col = i % 5;
        const row = Math.floor(i / 5);
        sim.addDot(createDot({ id: next++, side: team, pos: vec(cx + (col - 2) * 2.2, (row - 2) * 2.2) }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' });
    const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
    return { sim, driver };
  }

  it('does not bleed its pool into a superior camped force, then takes the point once the camper is weak', () => {
    const { sim, driver } = build();

    for (let t = 0; t < 3600 && sim.getMatchResult() === null; t++) driver.runFrame(sim, DT, 1);

    // Feeding dots into the camp would draw B's pool down faster than the camper's.
    expect(sim.getPool('B')).toBeGreaterThanOrEqual(sim.getPool('A'));
    expect(sim.dots.filter((d) => d.side === 'B').length).toBeGreaterThan(12 / 2);
    expect(sim.capturePoints[2]!.owner).toBe('B');

    // The camper pulls twenty dots back to its base, leaving four on the point: now the odds favour a strike.
    driver.queueOrder({
      owner: 'A',
      selection: { kind: 'ids', ids: Array.from({ length: 20 }, (_, i) => i + 5) },
      path: [vec(-14, 14)],
    });
    for (let t = 0; t < 1800 && sim.getMatchResult() === null; t++) driver.runFrame(sim, DT, 1);

    expect(sim.capturePoints[1]!.owner).toBe('B');
  });
});

describe('AiController closed loop: rotating the wounded out of a brawl', () => {
  /**
   * Flat five-point lane 50 apart with a neutral MID. Both armies of 12 are sent at MID at
   * once and meet there in an even brawl; A never gives another order, so its hurt dots
   * fight to the death while B (the AI) may rotate its own out to heal.
   */
  function build(): { sim: Simulation; driver: SinglePlayerDriver } {
    const points = (['A', 'A', null, 'B', 'B'] as const).map((owner, k) => ({ pos: vec(k * 50, 0), radius: 10, owner }));
    const sim = new Simulation({
      capturePoints: points,
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
      timeLimit: 600,
    });
    let next = 1;
    for (const [team, cx] of [['A', 50], ['B', 150]] as const) {
      for (let i = 0; i < 12; i++) {
        const col = i % 5;
        const row = Math.floor(i / 5);
        sim.addDot(createDot({ id: next++, side: team, pos: vec(cx + (col - 2) * 2.2, (row - 2) * 2.2) }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' });
    const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: Array.from({ length: 12 }, (_, i) => i + 1) }, path: [vec(100, 0)] });
    return { sim, driver };
  }

  it('wins the meeting engagement at MID while drawing far less from its pool than the foe', () => {
    const { sim, driver } = build();

    for (let t = 0; t < 7200 && sim.getMatchResult() === null; t++) driver.runFrame(sim, DT, 1);

    expect(sim.capturePoints[2]!.owner).toBe('B');
    expect(sim.getPool('B')).toBeGreaterThan(sim.getPool('A'));
  });
});

describe('AiController closed loop vs an idle opponent', () => {
  function build(): { sim: Simulation; driver: SinglePlayerDriver } {
    const layout = generateLayout({ seed: 7 });
    const sim = new Simulation({
      capturePoints: layout.capturePoints,
      obstacles: layout.obstacles,
      world: { width: layout.width, height: layout.height },
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
      timeLimit: 600,
    });
    const id = { next: 1 };
    // A holds its base idle (no target); B is the AI and must come take the map.
    for (const [team, base] of [['A', layout.capturePoints[0]!.pos], ['B', layout.capturePoints[4]!.pos]] as const) {
      for (let i = 0; i < 12; i++) {
        sim.addDot(createDot({ id: id.next++, side: team, pos: vec(base.x, base.y + (i - 5.5) * 2.2) }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' }); // human A queues nothing → idle
    const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
    return { sim, driver };
  }

  it('engages and takes ground and strands no dot', () => {
    const { sim, driver } = build();
    const bStart = sim.capturePoints.filter((p) => p.owner === 'B').length;

    const strandedTicks = new Map<number, number>();
    let maxStranded = 0;
    const TICKS = 3600; // 60 s
    for (let t = 0; t < TICKS && sim.getMatchResult() === null; t++) {
      driver.runFrame(sim, DT, 1);
      for (const d of sim.dots) {
        if (d.side !== 'B') continue;
        const nearestGap = Math.min(...sim.capturePoints.map((p) => distance(d.pos, p.pos) - p.radius));
        const stranded = d.arrived && nearestGap > 6; // arrived, but not on any point
        const run = stranded ? (strandedTicks.get(d.id) ?? 0) + 1 : 0;
        strandedTicks.set(d.id, run);
        maxStranded = Math.max(maxStranded, run);
      }
    }

    // Engaged the objective: B took ground it did not start with.
    const bEnd = sim.capturePoints.filter((p) => p.owner === 'B').length;
    expect(bEnd).toBeGreaterThan(bStart);
    // No dot parked in open space away from every arena for over 10 s.
    expect(maxStranded).toBeLessThan(10 * 60);
  });

  it('produces a bit-identical run twice (determinism)', () => {
    const a = build();
    const b = build();
    for (let t = 0; t < 900; t++) {
      a.driver.runFrame(a.sim, DT, 1);
      b.driver.runFrame(b.sim, DT, 1);
    }
    expect(a.sim.dots.map((d) => d.id)).toEqual(b.sim.dots.map((d) => d.id));
    for (const da of a.sim.dots) {
      const db = b.sim.dots.find((d) => d.id === da.id)!;
      expect(da.pos.x).toBe(db.pos.x);
      expect(da.pos.y).toBe(db.pos.y);
      expect(da.hp).toBe(db.hp);
    }
  });
});

describe('AiController posture: the anchor fight comes first', () => {
  // B owns MID and its side; its front is P1 (x=40) and its anchor is MID (x=80).
  const owners: (SideId | null)[] = ['A', 'A', 'B', 'B', 'B'];
  const everyone = Array.from({ length: 12 }, (_, i) => i + 1);

  it('does not launch a wave through a foe blob straddling its anchor, however empty the front', () => {
    const ai = new AiController('B', { cadence: 1, difficulty: 'hard' });
    const mine = grid(1, 'B', 12, 84); // gathered on the anchor, on its own side of the centre
    // Thirteen foes across the anchor's forward rim: some inside the arena, the rest just past it
    // toward the empty front. One reserve evens the totals, so only the local odds decide.
    const blob = [...grid(101, 'A', 12, 70), dot(113, 'A', 76, 2.2)];
    const orders = ai.decide(view([...mine, ...blob], lane(owners), { pool: { A: 0, B: 1 } }));

    expect(idsTo(orders, 40)).toEqual([]); // nobody marches through the blob
    expect(orders).toHaveLength(1);
    expect(idsOf(orders[0]!)).toEqual(everyone); // everyone stays together at the anchor...
    const nearest = Math.min(...blob.map((d) => distance(d.pos, endpoint(orders[0]!))));
    expect(nearest).toBeGreaterThan(2); // ...standing off the nearest intruder...
    expect(nearest).toBeLessThanOrEqual(4.5); // ...close enough that the front column meets it
  });
});

describe('AiController closed loop: a foe blob on the anchor whose owner hunts the AI', () => {
  /**
   * Flat five-point lane 50 apart. Twenty-four foes stand across the forward rim of B's anchor
   * (MID) from the start, and every second their owner sends all of them at the half of B's
   * dots nearest its own mass — the reacting human of the recordings, who meets every wave with
   * everything. B (the AI) has 24 on MID. Even reserves.
   */
  function build(): { sim: Simulation; driver: SinglePlayerDriver } {
    const points = (['A', 'A', 'B', 'B', 'B'] as const).map((owner, k) => ({ pos: vec(k * 50, 0), radius: 10, owner }));
    const sim = new Simulation({
      capturePoints: points,
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
      timeLimit: 600,
    });
    let next = 1;
    for (const [team, cx] of [['A', 92], ['B', 106]] as const) {
      for (let i = 0; i < 24; i++) {
        const col = i % 5;
        const row = Math.floor(i / 5);
        const pos = vec(cx + (col - 2) * 2.2, (row - 2) * 2.2);
        sim.addDot(createDot({ id: next++, side: team, pos, target: team === 'A' ? pos : null }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' });
    const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
    return { sim, driver };
  }

  function centroidOf(dots: readonly { pos: Vec2 }[]): Vec2 {
    let x = 0;
    let y = 0;
    for (const d of dots) {
      x += d.pos.x / dots.length;
      y += d.pos.y / dots.length;
    }
    return { x, y };
  }

  /** The hunter: every A dot converges on the centroid of the half of B's dots nearest A's own mass. */
  function hunt(sim: Simulation, driver: SinglePlayerDriver): void {
    const a = sim.dots.filter((d) => d.side === 'A');
    const b = sim.dots.filter((d) => d.side === 'B');
    if (a.length === 0 || b.length === 0) return;
    const mass = centroidOf(a);
    const nearest = [...b].sort((p, q) => distance(p.pos, mass) - distance(q.pos, mass)).slice(0, Math.ceil(b.length / 2));
    const at = centroidOf(nearest);
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: a.map((d) => d.id) }, path: [vec(at.x, at.y)] });
  }

  it('defeats a pursuing blob rather than retreating to extinction', () => {
    const { sim, driver } = build();

    for (let t = 0; t < 5400 && sim.getMatchResult() === null; t++) {
      if (t % 60 === 0) hunt(sim, driver);
      driver.runFrame(sim, DT, 1);
    }

    expect(sim.getMatchResult()?.winner).toBe('B');
  });
});

it('keeps payload crew and screen orders independent across decisions', () => {
  const traces: AiDecisionTrace[] = [];
  const ai = new AiController('A', {
    cadence: 1,
    objectivesFor: () => [{ verb: 'escort', targetId: 'cart', priority: 1 }],
    onDecision: (trace) => traces.push(trace),
  });
  const dots = Array.from({ length: 10 }, (_, i) => dot(i + 1, 'A', 45, 20));
  // Moving units must not trigger the stalled-movement watchdog.
  dots.forEach((d) => { d.vel = { x: 1, y: 0 }; });
  dots.push(dot(20, 'B', 57, 20));
  const board = view(dots, [], {
    payloads: [{ id: 'cart', side: 'A', pos: { x: 45, y: 20 }, radius: 4 }],
  });
  expect(ai.decide(board)).toHaveLength(2);
  const [crew, screen] = traces.at(-1)!.goals.map((g) => g.assigned);
  expect(crew).toBeGreaterThan(0);
  expect(screen).toBeGreaterThan(0);
  expect(crew! + screen!).toBe(10);
  expect(ai.decide(board)).toEqual([]);
  // The screen follows a moving enemy without reissuing the crew's cart order.
  dots[10]!.pos.x = 58;
  const changed = ai.decide(board);
  expect(changed).toHaveLength(1);
  expect(idsOf(changed[0]!)).toHaveLength(screen!);
  // Reunite after the threat leaves, then split again without stale cache entries.
  dots[10]!.pos.x = 100;
  expect(idsOf(ai.decide(board)[0]!)).toHaveLength(10);
  dots[10]!.pos.x = 57;
  expect(ai.decide(board)).toHaveLength(2);
});

describe('AiController and scripted waves', () => {
  /**
   * B holds six dots (ids 1–6) near its side of the board; a trigger spawns a
   * routed B wave of four in the east and marches it west along `lane` to `gate`.
   * A capture point in the middle gives the AI something to do with its dots.
   */
  function scriptedSim(): Simulation {
    const sim = new Simulation({
      sides: ['A', 'B'],
      reinforcementPool: 0,
      capturePoints: [{ id: 'mid', pos: vec(100, 50), requires: { A: ['mid'], B: ['mid'] } }],
      regions: [
        { kind: 'region', id: 'drop', shape: 'circle', pos: vec(180, 20), radius: 5 },
        { kind: 'region', id: 'lane', shape: 'circle', pos: vec(160, 20), radius: 3 },
        { kind: 'region', id: 'gate', shape: 'circle', pos: vec(140, 20), radius: 3 },
      ],
      ruleset: {
        timers: [],
        triggers: [
          {
            id: 'wave',
            when: 'everyTick',
            conditions: [],
            effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'drop', count: 4, route: ['lane', 'gate'] }],
            once: true,
            enabled: true,
          },
        ],
      },
    });
    for (let id = 1; id <= 6; id++) sim.addDot(createDot({ id, side: 'B', pos: vec(170, 70 + id * 2.2) }));
    sim.addDot(createDot({ id: 7, side: 'A', pos: vec(20, 50) }));
    return sim;
  }

  function orderedIds(orders: MoveOrder[]): Set<number> {
    return new Set(orders.flatMap((o) => (o.selection.kind === 'ids' ? o.selection.ids : [])));
  }

  const waveIds = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B' && d.id > 7).map((d) => d.id);
  const decide = (sim: Simulation) =>
    new AiController('B', { difficulty: 'medium', objectivesFor: capturePointObjectives }).decide(buildBoardView(sim));

  it('commands its other dots but leaves a wave that is still marching its route alone', () => {
    const sim = scriptedSim();
    sim.step(DT);

    const ordered = orderedIds(decide(sim));

    expect(waveIds(sim)).toHaveLength(4);
    expect(waveIds(sim).some((id) => ordered.has(id))).toBe(false);
    expect([1, 2, 3, 4, 5, 6].some((id) => ordered.has(id))).toBe(true);
  });

  it('takes the wave under command once it reaches the end of its route', () => {
    const sim = scriptedSim();
    for (let t = 0; t < 60 * 8; t++) sim.step(DT);

    const ordered = orderedIds(decide(sim));

    expect(waveIds(sim)).toHaveLength(4);
    expect(waveIds(sim).some((id) => ordered.has(id))).toBe(true);
  });
});

describe('AiController — its own civilians', () => {
  it('gives its own civilians no orders, scripted or not: they are not fighters', () => {
    const civilians = grid(200, 'B', 3, 88, 0).map((d) => ({ ...d, civilian: true }));
    const ai = new AiController('B', { cadence: 1 });
    ai.decide(view([...grid(1, 'A', 4, 40), ...grid(100, 'B', 10, 120), ...civilians.map((d) => ({ ...d, scripted: true }))], lane(['A', 'A', 'A', 'B', 'B'])));

    const orders = ai.decide(view([...grid(1, 'A', 4, 40), ...grid(100, 'B', 10, 120), ...civilians], lane(['A', 'A', 'A', 'B', 'B'])));

    expect(orders.length).toBeGreaterThan(0);
    expect(orders.flatMap(idsOf).filter((id) => id >= 200)).toEqual([]);
  });

  it('marks the simulation\u2019s civilians as such on the board it plans from', () => {
    const sim = new Simulation({});
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(10, 10), role: 'civilian' }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(20, 10) }));

    expect(buildBoardView(sim).dots.map((d) => d.civilian === true)).toEqual([true, false]);
  });
});

describe('AiController — a scripted wave handed over at the front', () => {
  /** B holds x 120 and 160; its front is the A point at x 80, held by an A force too strong to strike. */
  const points = () => lane(['A', 'A', 'A', 'B', 'B']);
  const garrison = () => [...grid(1, 'A', 20, 80), ...grid(100, 'B', 10, 120)];
  const wave = (scripted: boolean) => grid(200, 'B', 4, 88, 0).map((d) => (scripted ? { ...d, scripted: true } : d));
  const WAVE_IDS = [200, 201, 202, 203];

  it('keeps the arrived wave pressing the front instead of walking it back to the rally', () => {
    const ai = new AiController('B', { cadence: 1 });
    ai.decide(view([...garrison(), ...wave(true)], points()));

    const orders = ai.decide(view([...garrison(), ...wave(false)], points()));

    expect(idsTo(orders, 80)).toEqual(expect.arrayContaining(WAVE_IDS));
    expect(idsTo(orders, 120)).not.toEqual(expect.arrayContaining([200]));
  });

  it('lets a wave the script marched home, beside the anchor, rally there as reinforcements', () => {
    const ai = new AiController('B', { cadence: 1 });
    const home = (scripted: boolean) => grid(200, 'B', 4, 126, 0).map((d) => (scripted ? { ...d, scripted: true } : d));
    ai.decide(view([...garrison(), ...home(true)], points()));

    const orders = ai.decide(view([...garrison(), ...home(false)], points()));

    expect(idsTo(orders, 120)).toEqual(expect.arrayContaining([200, 201, 202, 203]));
  });

  it('sends dots that never marched a scripted route to the rally as before', () => {
    const ai = new AiController('B', { cadence: 1 });
    ai.decide(view([...garrison(), ...wave(false)], points()));

    const orders = ai.decide(view([...garrison(), ...wave(false)], points()));

    expect(idsTo(orders, 120)).toEqual(expect.arrayContaining([200, 201, 202, 203]));
  });

  it('leaves the spearhead out of the strength the rest of the force plans with', () => {
    const traces: AiDecisionTrace[] = [];
    const withWave = new AiController('B', { cadence: 1, onDecision: (t) => traces.push(t) });
    withWave.decide(view([...garrison(), ...wave(true)], points()));
    withWave.decide(view([...garrison(), ...wave(false)], points()));
    withWave.decide(view([...garrison(), ...wave(false)], points()));
    const without: AiDecisionTrace[] = [];
    new AiController('B', { cadence: 1, onDecision: (t) => without.push(t) }).decide(view(garrison(), points()));

    expect(traces[traces.length - 1]!.wave).toBe(without[0]!.wave);
  });

  it('folds the wave back into the plan once the front moves', () => {
    const ai = new AiController('B', { cadence: 1 });
    ai.decide(view([...garrison(), ...wave(true)], points()));
    ai.decide(view([...garrison(), ...wave(false)], points()));

    // B has taken x 80: the front is now x 40 and x 80 its anchor.
    const moved = lane(['A', 'A', 'B', 'B', 'B']);
    const orders = ai.decide(view([...grid(1, 'A', 20, 40), ...grid(100, 'B', 10, 120), ...wave(false)], moved));
    const waveOrder = orders.find((o) => idsOf(o).includes(200));
    const restOrder = orders.find((o) => idsOf(o).includes(100));

    expect(waveOrder).toBeDefined();
    expect(waveOrder).toBe(restOrder);
  });
});

describe('AiController — waves handed over at different points', () => {
  /** B takes two A points, north and south, from its camp in the east; both held by strong A forces. */
  const at = (id: string, x: number, y: number, owner: SideId): PointView => ({ ...point(x, owner), id, pos: { x, y } });
  const points = () => [at('north', 100, -60, 'A'), at('south', 100, 60, 'A'), at('camp', 220, 0, 'B')];
  const objectivesFor = () => [
    { verb: 'take' as const, targetId: 'north', priority: 10 },
    { verb: 'take' as const, targetId: 'south', priority: 10 },
    { verb: 'hold' as const, targetId: 'camp', priority: 1 },
  ];
  const defenders = () => [...grid(1, 'A', 15, 100, -60), ...grid(30, 'A', 15, 100, 60), ...grid(100, 'B', 6, 220, 0)];
  const waves = (scripted: boolean) =>
    [...grid(200, 'B', 4, 110, -56), ...grid(300, 'B', 4, 110, 56)].map((d) => (scripted ? { ...d, scripted: true } : d));

  it('keeps each wave pressing the point it was marched to', () => {
    const ai = new AiController('B', { cadence: 1, objectivesFor });
    ai.decide(view([...defenders(), ...waves(true)], points()));

    const orders = ai.decide(view([...defenders(), ...waves(false)], points()));
    const toPoint = (x: number, y: number) =>
      orders.filter((o) => Math.abs(endpoint(o).x - x) < 0.01 && Math.abs(endpoint(o).y - y) < 0.01).flatMap(idsOf);

    expect(toPoint(100, -60)).toEqual(expect.arrayContaining([200, 201, 202, 203]));
    expect(toPoint(100, 60)).toEqual(expect.arrayContaining([300, 301, 302, 303]));
  });
});
