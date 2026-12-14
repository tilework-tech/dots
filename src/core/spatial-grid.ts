/**
 * A reusable uniform spatial hash: items (non-negative integers, usually dot
 * indices) bucketed under a numeric cell key (`cellKey`). It behaves like a
 * `Map<number, number[]>` rebuilt every step — each cell lists its items in the
 * order they were added, and keys compare like Map keys (`-0` is `0`, `NaN` is one
 * key) — but rebuilding it allocates nothing once its buffers have grown to the
 * largest build seen.
 *
 * Build with `reset()`, `add(key, item)` for every item, then `finish()`. Read a
 * cell with `find(key)` (its slot, or -1 when nothing was added under it) and
 * `items[start(slot)]` up to `items[end(slot)]`.
 */
export class SpatialGrid {
  /** Every item, grouped by cell, each cell in insertion order (valid after `finish`). */
  items = new Int32Array(16);
  private itemSlot = new Int32Array(16);
  private itemValue = new Int32Array(16);
  private slotKey = new Float64Array(16);
  private slotPos = new Int32Array(16);
  private starts = new Int32Array(17);
  private cursor = new Int32Array(17);
  /** Open-addressed key -> slot + 1 (0 is empty). */
  private table = new Int32Array(32);
  private mask = 31;
  private count = 0;
  private slots = 0;
  private nanSlot = -1;

  reset(): void {
    const table = this.table;
    const slotPos = this.slotPos;
    for (let s = 0; s < this.slots; s++) if (slotPos[s]! >= 0) table[slotPos[s]!] = 0;
    this.count = 0;
    this.slots = 0;
    this.nanSlot = -1;
  }

  add(key: number, item: number): void {
    if (this.count === this.itemSlot.length) this.grow();
    const slot = this.slotFor(key, true);
    this.itemSlot[this.count] = slot;
    this.itemValue[this.count] = item;
    this.count++;
  }

  finish(): void {
    const slots = this.slots;
    const starts = this.starts;
    const cursor = this.cursor;
    for (let s = 0; s <= slots; s++) starts[s] = 0;
    const n = this.count;
    const itemSlot = this.itemSlot;
    for (let i = 0; i < n; i++) starts[itemSlot[i]! + 1]!++;
    for (let s = 0; s < slots; s++) starts[s + 1]! += starts[s]!;
    for (let s = 0; s < slots; s++) cursor[s] = starts[s]!;
    const items = this.items;
    const itemValue = this.itemValue;
    for (let i = 0; i < n; i++) items[cursor[itemSlot[i]!]!++] = itemValue[i]!;
  }

  /** The slot of the cell under `key`, or -1 when no item was added under it. */
  find(key: number): number {
    return this.slotFor(key, false);
  }

  start(slot: number): number {
    return this.starts[slot]!;
  }

  end(slot: number): number {
    return this.starts[slot + 1]!;
  }

  private slotFor(key: number, insert: boolean): number {
    if (key !== key) {
      if (this.nanSlot < 0 && insert) this.nanSlot = this.newSlot(key, -1);
      return this.nanSlot;
    }
    const table = this.table;
    const mask = this.mask;
    let h = hash(key) & mask;
    for (;;) {
      const entry = table[h]!;
      if (entry === 0) {
        if (!insert) return -1;
        const slot = this.newSlot(key, h);
        table[h] = slot + 1;
        return slot;
      }
      if (this.slotKey[entry - 1] === key) return entry - 1;
      h = (h + 1) & mask;
    }
  }

  private newSlot(key: number, pos: number): number {
    const slot = this.slots++;
    this.slotKey[slot] = key;
    this.slotPos[slot] = pos;
    return slot;
  }

  /** Double every buffer (items and slots never outnumber the item capacity) and rehash. */
  private grow(): void {
    const cap = this.itemSlot.length * 2;
    this.items = new Int32Array(cap);
    this.itemSlot = copyInto(new Int32Array(cap), this.itemSlot);
    this.itemValue = copyInto(new Int32Array(cap), this.itemValue);
    this.slotKey = copyInto(new Float64Array(cap), this.slotKey);
    this.slotPos = new Int32Array(cap);
    this.starts = new Int32Array(cap + 1);
    this.cursor = new Int32Array(cap + 1);
    this.table = new Int32Array(cap * 2);
    this.mask = cap * 2 - 1;
    for (let s = 0; s < this.slots; s++) {
      const key = this.slotKey[s]!;
      if (key !== key) {
        this.slotPos[s] = -1;
        continue;
      }
      let h = hash(key) & this.mask;
      while (this.table[h] !== 0) h = (h + 1) & this.mask;
      this.table[h] = s + 1;
      this.slotPos[s] = h;
    }
  }
}

function copyInto<T extends Int32Array | Float64Array>(to: T, from: T): T {
  to.set(from);
  return to;
}

/** A well-mixed 32-bit hash of a (non-NaN) number, using all of its integer bits. */
function hash(key: number): number {
  const lo = key | 0;
  const hi = Math.floor(key / 4294967296) | 0;
  let h = Math.imul(lo ^ Math.imul(hi, 0x85ebca6b), 0x9e3779b1);
  h ^= h >>> 15;
  return h;
}
