import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import { LockstepSession } from '../net/lockstep';
import type { MoveOrder } from '../input/order';
import type { CaptureEvent, LogEvent, OrderEvent, RunStartEvent, SnapshotEvent } from './events';
import { LOG_VERSION } from './events';
import { linearCpMatchDefinition } from '../core/matchdef';
import { MatchLogger } from './matchLogger';

const DT = 1 / 60;

function moveAll(team: 'A' | 'B', to: { x: number; y: number }): MoveOrder {
  return { owner: team, selection: { kind: 'all' }, path: [to] };
}

describe('MatchLogger — the full observability pipeline into an in-memory sink', () => {
  it('records the run header, applied orders, diffed sim events, and periodic snapshots', () => {
    const log: LogEvent[] = [];
    const logger = new MatchLogger((e) => log.push(e), 60);

    // A single A dot standing on a neutral point captures it over ~10s.
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    const session = new LockstepSession({
      localPlayer: 'A',
      inputDelay: 2,
      onTurnApplied: (tick, player, order, grabbed) => logger.order(tick, player, order, grabbed),
    });

    logger.runStart({
      runId: '1700000000000-solo-1',
      mode: 'solo',
      difficulty: 'hard',
      localTeam: 'A',
      version: LOG_VERSION,
      wallClock: 0,
      matchDef: linearCpMatchDefinition({ seed: 1 }),
    });

    // Record both players' turns up front (A issues a grab-all on tick 2), then
    // drain every ready tick, logging each executed tick's diffed sim state.
    const TICKS = 800;
    for (let t = 0; t < TICKS; t++) {
      session.receiveTurn({ tick: t, player: 'A', orders: t === 2 ? [moveAll('A', vec(0, 0))] : [] });
      session.receiveTurn({ tick: t, player: 'B', orders: [] });
    }
    let executed = 0;
    while (session.advanceOne(sim, DT)) {
      logger.observe(sim, executed);
      executed++;
    }

    // The header is first, carrying the full match definition (seed and all).
    expect(log[0]).toMatchObject({ type: 'run_start', runId: '1700000000000-solo-1' });
    expect((log[0] as RunStartEvent).matchDef.seed).toBe(1);

    // The applied A order was tapped through the observer with its grab count.
    const order = log.find((e): e is OrderEvent => e.type === 'order');
    expect(order).toMatchObject({ tick: 2, player: 'A', grabbed: 1 });

    // The differ turned the point's ownership flip into a capture event.
    const capture = log.find((e): e is CaptureEvent => e.type === 'capture');
    expect(capture).toBeDefined();
    expect(capture!.to).toBe('A');

    // Periodic snapshots landed (at least the tick-0 one), each carrying the board.
    const snapshots = log.filter((e): e is SnapshotEvent => e.type === 'snapshot');
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots[0]!.dots).toHaveLength(1);
  });
});
