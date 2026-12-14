/**
 * The wire unit of the lockstep net layer: a `TurnCommand` is one player's
 * committed input for a single simulation tick. It is fully serializable (a
 * tick index, a team, and a list of plain-data `MoveOrder`s), so the future
 * socket transport is a `JSON.stringify`/`parse` no-op at the boundary. An empty
 * `orders` list is a real, required no-op turn — a peer must send a turn every
 * tick so the others can tell "did nothing" from "not yet arrived".
 */

import type { ParticipantId } from '../core/matchdef';
import type { MoveOrder, Selection } from '../input/order';

/** One player's committed orders for one simulation tick (empty = a no-op turn). */
export interface TurnCommand {
  /** The tick this turn executes on (an agreed `executeTick`). */
  tick: number;
  /** The participant that issued this turn. */
  player: ParticipantId;
  /** Orders to apply on `tick`; empty means the player did nothing that tick. */
  orders: MoveOrder[];
}

/** Deep-copy a selection so a stored order never aliases a caller's mutable vector. */
function cloneSelection(selection: Selection): Selection {
  if (selection.kind === 'radius') {
    return {
      kind: 'radius',
      center: { x: selection.center.x, y: selection.center.y },
      radius: selection.radius,
    };
  }
  if (selection.kind === 'ids') return { kind: 'ids', ids: [...selection.ids] };
  return { kind: 'all' };
}

/** Deep-copy a move order (path and selection) — the copy-on-store unit. */
export function cloneMoveOrder(order: MoveOrder): MoveOrder {
  return {
    owner: order.owner,
    selection: cloneSelection(order.selection),
    path: order.path.map((p) => ({ x: p.x, y: p.y })),
  };
}

/** Deep-copy a turn command, including every order it carries. */
export function cloneTurnCommand(turn: TurnCommand): TurnCommand {
  return {
    tick: turn.tick,
    player: turn.player,
    orders: turn.orders.map(cloneMoveOrder),
  };
}
