import { describe, expect, it } from 'vitest';
import { cellKey } from './cell-key';
import { SpatialGrid } from './spatial-grid';

function cell(grid: SpatialGrid, key: number): number[] {
  const out: number[] = [];
  const slot = grid.find(key);
  if (slot < 0) return out;
  for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) out.push(grid.items[k]!);
  return out;
}

function build(grid: SpatialGrid, entries: readonly [number, number][]): void {
  grid.reset();
  for (const [key, item] of entries) grid.add(key, item);
  grid.finish();
}

describe('SpatialGrid', () => {
  it('lists each cell’s items in the order they were added', () => {
    const grid = new SpatialGrid();
    build(grid, [[cellKey(0, 0), 5], [cellKey(1, 0), 2], [cellKey(0, 0), 1], [cellKey(-3, 7), 9], [cellKey(0, 0), 4]]);
    expect(cell(grid, cellKey(0, 0))).toEqual([5, 1, 4]);
    expect(cell(grid, cellKey(1, 0))).toEqual([2]);
    expect(cell(grid, cellKey(-3, 7))).toEqual([9]);
  });

  it('has nothing in a cell no item was added to', () => {
    const grid = new SpatialGrid();
    build(grid, [[cellKey(2, 2), 0]]);
    expect(grid.find(cellKey(2, 3))).toBe(-1);
    expect(cell(grid, cellKey(-1, -1))).toEqual([]);
  });

  it('forgets the previous contents when rebuilt', () => {
    const grid = new SpatialGrid();
    build(grid, [[cellKey(0, 0), 0], [cellKey(1, 1), 1]]);
    build(grid, [[cellKey(1, 1), 7]]);
    expect(cell(grid, cellKey(0, 0))).toEqual([]);
    expect(cell(grid, cellKey(1, 1))).toEqual([7]);
  });

  it('keys cells the way a Map would: -0 is 0 and NaN is one cell', () => {
    const grid = new SpatialGrid();
    build(grid, [[-0, 1], [0, 2], [NaN, 3], [NaN, 4]]);
    expect(cell(grid, 0)).toEqual([1, 2]);
    expect(cell(grid, NaN)).toEqual([3, 4]);
  });

  it('tells apart cells whose keys differ only beyond 32 bits', () => {
    const grid = new SpatialGrid();
    build(grid, [[cellKey(0, 0), 1], [cellKey(1024, 0), 2], [cellKey(-1024, 0), 3], [cellKey(2048, -5), 4], [cellKey(0, -5), 5]]);
    expect(cell(grid, cellKey(0, 0))).toEqual([1]);
    expect(cell(grid, cellKey(1024, 0))).toEqual([2]);
    expect(cell(grid, cellKey(-1024, 0))).toEqual([3]);
    expect(cell(grid, cellKey(2048, -5))).toEqual([4]);
    expect(cell(grid, cellKey(0, -5))).toEqual([5]);
  });

  it('is empty after a build with no items, even right after a full one', () => {
    const grid = new SpatialGrid();
    build(grid, [[cellKey(0, 0), 1]]);
    build(grid, []);
    expect(grid.find(cellKey(0, 0))).toBe(-1);
  });

  it('keeps only the small build after a much larger one', () => {
    const grid = new SpatialGrid();
    const big: [number, number][] = [];
    for (let i = 0; i < 5000; i++) big.push([cellKey(i % 97, Math.floor(i / 97)), i]);
    build(grid, big);
    build(grid, [[cellKey(3, 0), 42], [cellKey(3, 0), 7]]);
    expect(cell(grid, cellKey(3, 0))).toEqual([42, 7]);
    expect(cell(grid, cellKey(4, 0))).toEqual([]);
  });

  it('matches a Map of arrays over many random rebuilds of growing size', () => {
    const grid = new SpatialGrid();
    let seed = 12345;
    const rand = (): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    for (let round = 0; round < 40; round++) {
      const n = 1 + Math.floor(rand() * (round * 50 + 10));
      const span = 1 + Math.floor(rand() * 40);
      const entries: [number, number][] = [];
      const expected = new Map<number, number[]>();
      for (let i = 0; i < n; i++) {
        const key = cellKey(Math.floor(rand() * span) - 5, Math.floor(rand() * span) - 5);
        entries.push([key, i]);
        const bucket = expected.get(key);
        if (bucket === undefined) expected.set(key, [i]);
        else bucket.push(i);
      }
      build(grid, entries);
      for (const [key, items] of expected) expect(cell(grid, key)).toEqual(items);
      for (let probe = 0; probe < 50; probe++) {
        const key = cellKey(Math.floor(rand() * (span + 10)) - 10, Math.floor(rand() * (span + 10)) - 10);
        expect(cell(grid, key)).toEqual(expected.get(key) ?? []);
      }
    }
  });
});
