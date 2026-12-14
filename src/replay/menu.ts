/**
 * The pure replay-picker model: turn a list of log filenames (from `GET /__log`)
 * into tappable rows, and resolve a tap to the chosen file. No DOM — the app
 * boundary draws each row's label at its rect and routes taps through the hit-test,
 * so the layout and selection are unit-tested headlessly.
 */

export interface ReplayRow {
  file: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const MARGIN = 0.08; // side margin as a fraction of viewport width
const TOP = 0.14; // first row's top as a fraction of viewport height
const ROW_H = 0.09; // row height as a fraction of viewport height
const GAP = 0.02; // gap between rows as a fraction of viewport height

/** Lay newest-first log files out as a vertical list of tappable rows. */
export function replayRows(files: readonly string[], viewport: { width: number; height: number }): ReplayRow[] {
  const x = viewport.width * MARGIN;
  const width = viewport.width * (1 - 2 * MARGIN);
  const height = viewport.height * ROW_H;
  const step = viewport.height * (ROW_H + GAP);
  const ordered = [...files].sort().reverse(); // newest run ids (epoch-prefixed) first
  return ordered.map((file, i) => ({
    file,
    x,
    y: viewport.height * TOP + i * step,
    width,
    height,
  }));
}

/** The file whose row contains a tap, or `null` when the tap missed every row. */
export function hitTestReplayRows(rows: readonly ReplayRow[], tap: { x: number; y: number }): string | null {
  for (const row of rows) {
    if (tap.x >= row.x && tap.x <= row.x + row.width && tap.y >= row.y && tap.y <= row.y + row.height) {
      return row.file;
    }
  }
  return null;
}
