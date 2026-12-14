/** What an in-progress grab is about to take, for the label beside the finger. */
export interface SelectionLabelInput {
  /** Dots the gesture would move if released now. */
  grabbed: number;
  /** Size of the whole company those dots were taken from; null when there is none to compare. */
  company: number | null;
  /** Whether the drag has begun (the selection is locked). */
  dragging: boolean;
  /** Whether what is under the press is the player's own but takes no orders. */
  locked: boolean;
}

/** The label beside an in-progress grab: a large count and, when only part is taken, a small hint. */
export interface SelectionLabel {
  /** What the grab takes: "12 of 36", "36 selected", or why it takes no one. */
  count: string;
  /** How to take the rest, or null when there is nothing more to say. */
  hint: string | null;
}

/**
 * The label beside an in-progress grab. A grab that holds only part of its group says so
 * and teaches the hold: while it grows, "Keep holding to select all."; once a drag locks the part,
 * "Hold longer to select all." for next time.
 */
export function selectionLabel({ grabbed, company, dragging, locked }: SelectionLabelInput): SelectionLabel {
  if (grabbed === 0) return { count: locked ? 'You can’t move this unit.' : dragging ? 'No troops selected' : '0 selected', hint: null };
  if (company === null || grabbed >= company) return { count: `${grabbed} selected`, hint: null };
  return { count: `${grabbed} of ${company}`, hint: dragging ? 'Hold longer to select all.' : 'Keep holding to select all.' };
}

type Point = { x: number; y: number };
type Size = { width: number; height: number };
/** A fingertip's reach (CSS px): the label keeps out of it. */
const FINGER_PX = 44;
/** How far (CSS px) the label keeps from the point it labels. */
const POINT_PX = 14;
/** The gap (CSS px) between the label and the point it stands beside. */
const GAP_PX = 28;

/**
 * Where to centre a label of `size` (CSS px) for a grab at `anchor` (the pointer, or a touch
 * drag's aim point) with a finger at `finger` (null for a mouse): right above the anchor when
 * there is room, else above and to one side, beside it or below — always fully on screen,
 * never over the fingertip, the point it labels or any of `avoid` (such as the loupe).
 */
export function labelPlacement(anchor: Point, finger: Point | null, size: Size, view: Size, avoid: readonly { x: number; y: number; r: number }[] = []): Point {
  const halfW = size.width / 2, halfH = size.height / 2;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const fit = (p: Point): Point => ({ x: clamp(p.x, halfW, view.width - halfW), y: clamp(p.y, halfH, view.height - halfH) });
  /** The distance from `p` to the nearest point of a label centred at `at`. */
  const reach = (at: Point, p: Point) => Math.hypot(clamp(p.x, at.x - halfW, at.x + halfW) - p.x, clamp(p.y, at.y - halfH, at.y + halfH) - p.y);
  const clear = (at: Point) => reach(at, anchor) >= POINT_PX && (finger === null || reach(at, finger) >= FINGER_PX) && avoid.every((c) => reach(at, c) >= c.r);
  const above = { x: anchor.x, y: Math.min(anchor.y - GAP_PX, finger === null ? Infinity : finger.y - FINGER_PX) - halfH };
  const left = { x: anchor.x - FINGER_PX - halfW, y: anchor.y };
  const right = { x: anchor.x + FINGER_PX + halfW, y: anchor.y };
  const below = { x: anchor.x, y: Math.max(anchor.y, finger?.y ?? anchor.y) + FINGER_PX + halfH };
  const candidates = [above, { x: above.x + halfW, y: above.y }, { x: above.x - halfW, y: above.y }, left, right, below].map(fit);
  return candidates.find(clear) ?? candidates[0]!;
}
