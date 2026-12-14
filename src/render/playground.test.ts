import { describe, expect, it } from 'vitest';
import { COLORS } from './colors';
import { PLAYGROUND_COLORS, hitTestPlayground, playgroundLayout, renderPlayground } from './playground';
import type { PlaygroundButton } from './playground';
import { generatePlaygroundView } from '../playground/index';
import type { PlaygroundRegion, PlaygroundView } from '../playground/index';
import type { Canvas2D } from './renderer';
import type { HudSurface } from './hud';

interface RecordedCall {
  method: string;
  args: readonly number[];
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  lineDash: readonly number[];
}

interface RecordedText {
  text: string;
}

/**
 * A recording surface satisfying both the world renderer's `Canvas2D` and the
 * overlay's `HudSurface`: it captures every shape call (with the style state active
 * at the call) and every text draw, so a test can assert what was drawn — the map
 * preview, the overlays, and the control/validation text — without a real canvas.
 */
function createRecorder(): {
  ctx: Canvas2D & HudSurface;
  calls: RecordedCall[];
  texts: RecordedText[];
} {
  const calls: RecordedCall[] = [];
  const texts: RecordedText[] = [];
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let lineDash: readonly number[] = [];
  let font = '';
  let textAlign = '';
  let textBaseline = '';
  const record = (method: string, args: number[]): void => {
    calls.push({ method, args, fillStyle, strokeStyle, lineWidth, lineDash });
  };
  const ctx: Canvas2D & HudSurface = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    fillRect: (x, y, w, h) => record('fillRect', [x, y, w, h]),
    beginPath: () => record('beginPath', []),
    arc: (x, y, r, a0, a1) => record('arc', [x, y, r, a0, a1]),
    moveTo: (x, y) => record('moveTo', [x, y]),
    lineTo: (x, y) => record('lineTo', [x, y]),
    fill: () => record('fill', []),
    stroke: () => record('stroke', []),
    setLineDash: (segments) => {
      lineDash = segments.slice();
      record('setLineDash', segments);
    },
    fillText: (text) => {
      texts.push({ text });
    },
  };
  return { ctx, calls, texts };
}

/** Collect the vertices of the filled polygon drawn in `color` (moveTo + lineTos before its fill). */
function filledPolygon(calls: readonly RecordedCall[], color: string): { x: number; y: number }[] | null {
  let current: { x: number; y: number }[] = [];
  for (const c of calls) {
    if (c.method === 'beginPath') current = [];
    else if (c.method === 'moveTo' || c.method === 'lineTo') current.push({ x: c.args[0]!, y: c.args[1]! });
    else if (c.method === 'fill' && c.fillStyle === color) return current;
  }
  return null;
}

const VIEWPORT = { width: 900, height: 600 };

/** The controls the playground must always offer. */
const REQUIRED_REGIONS: PlaygroundRegion[] = [
  { kind: 'theme', theme: 'freight-yard' },
  { kind: 'theme', theme: 'harbor' },
  { kind: 'seed-step', delta: -1 },
  { kind: 'seed-step', delta: 1 },
  { kind: 'seed-random' },
  { kind: 'overlay' },
  { kind: 'play' },
];

function regionsEqual(a: PlaygroundRegion, b: PlaygroundRegion): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'theme' && b.kind === 'theme') return a.theme === b.theme;
  if (a.kind === 'seed-step' && b.kind === 'seed-step') return a.delta === b.delta;
  return true;
}

function centerOf(button: PlaygroundButton): { x: number; y: number } {
  return { x: button.rect.x + button.rect.width / 2, y: button.rect.y + button.rect.height / 2 };
}

function copyOf(texts: readonly RecordedText[]): string {
  return texts.map((t) => t.text.toLowerCase()).join(' ');
}

const OK_VIEW: PlaygroundView = generatePlaygroundView({ theme: 'freight-yard', seed: 7, overlay: 'off' });

const FAILED_VIEW: PlaygroundView = {
  state: { theme: 'harbor', seed: 5, overlay: 'off' },
  result: {
    ok: false,
    theme: 'harbor',
    reason: 'could not generate a valid harbor 5CP map in 8 attempt(s)',
    rejected: [
      {
        attempt: 0,
        seed: 424242,
        code: 'unreachable',
        reason: 'a required position is inside an obstacle or not mutually reachable by a dot',
      },
    ],
  },
};

describe('playgroundLayout / hitTestPlayground', () => {
  it('offers a tappable control for the themes, seed steps, random, overlay, and play', () => {
    const laidOut = playgroundLayout(VIEWPORT).map((b) => b.region);

    for (const region of REQUIRED_REGIONS) {
      expect(laidOut.some((r) => regionsEqual(r, region))).toBe(true);
    }
  });

  it('resolves the center of each control back to that same control', () => {
    for (const button of playgroundLayout(VIEWPORT)) {
      expect(hitTestPlayground(VIEWPORT, centerOf(button))).toEqual(button.region);
    }
  });

  it('never lets two controls overlap, so every tap is unambiguous', () => {
    const buttons = playgroundLayout(VIEWPORT);
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i]!.rect;
        const b = buttons[j]!.rect;
        const overlaps =
          a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('keeps every control inside the viewport', () => {
    for (const { rect } of playgroundLayout(VIEWPORT)) {
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width);
      expect(rect.y + rect.height).toBeLessThanOrEqual(VIEWPORT.height);
    }
  });

  it('returns null for a tap outside every control', () => {
    expect(hitTestPlayground(VIEWPORT, { x: -10, y: -10 })).toBeNull();
  });
});

describe('renderPlayground', () => {
  it('shows the seed value and reports a valid result as validated', () => {
    const { ctx, texts } = createRecorder();

    renderPlayground(ctx, { ...OK_VIEW, state: { theme: 'harbor', seed: 7, overlay: 'off' } }, VIEWPORT);

    const copy = copyOf(texts);
    expect(copy).toContain('7'); // the resolved seed the generator was fed is shown
    // A successful generation is reported as validated (a distinct token: 'valid' also
    // occurs inside 'invalid' and in the failure reason 'a valid ... map').
    expect(copy).toContain('validated');
  });

  it('draws the generated obstacles as a map preview for a valid result', () => {
    const { ctx, calls } = createRecorder();

    renderPlayground(ctx, OK_VIEW, VIEWPORT);

    // The generator emits oriented-rectangle obstacles; the preview fills them.
    expect(filledPolygon(calls, COLORS.obstacle)).not.toBeNull();
  });

  it('surfaces the failure reason and a rejected candidate instead of a preview', () => {
    const { ctx, calls, texts } = createRecorder();

    renderPlayground(ctx, FAILED_VIEW, VIEWPORT);

    const copy = copyOf(texts);
    expect(copy).toContain('could not generate a valid harbor 5cp map');
    // The reproducible rejected candidate is shown (its distinctive human reason) so a
    // bad seed can be investigated.
    expect(copy).toContain('inside an obstacle');
    // The failure state is not mislabelled as validated.
    expect(copy).not.toContain('validated');
    // No map was produced, so no obstacle preview is drawn.
    expect(filledPolygon(calls, COLORS.obstacle)).toBeNull();
  });

  it('mutes the "Play this map" control when there is no valid map to play', () => {
    const ok = createRecorder();
    const failed = createRecorder();

    renderPlayground(ok.ctx, OK_VIEW, VIEWPORT);
    renderPlayground(failed.ctx, FAILED_VIEW, VIEWPORT);

    const playRect = playgroundLayout(VIEWPORT).find((b) => b.region.kind === 'play')!.rect;
    const playFill = (calls: RecordedCall[]): string | undefined =>
      calls.find(
        (c) => c.method === 'fillRect' && c.args[0] === playRect.x && c.args[1] === playRect.y && c.args[2] === playRect.width && c.args[3] === playRect.height,
      )?.fillStyle;

    // A valid map draws an active play control; a failed generation draws it muted, so
    // the developer can see there is nothing to launch.
    expect(playFill(ok.calls)).toBeDefined();
    expect(playFill(failed.calls)).toBeDefined();
    expect(playFill(failed.calls)).not.toBe(playFill(ok.calls));
  });

  it('fills walkable passability cells in its overlay color only when that overlay is on', () => {
    const off = createRecorder();
    const on = createRecorder();

    renderPlayground(off.ctx, { ...OK_VIEW, state: { ...OK_VIEW.state, overlay: 'off' } }, VIEWPORT);
    renderPlayground(on.ctx, { ...OK_VIEW, state: { ...OK_VIEW.state, overlay: 'passability' } }, VIEWPORT);

    const passCells = (calls: RecordedCall[]) =>
      calls.filter((c) => c.method === 'fillRect' && c.fillStyle === PLAYGROUND_COLORS.passability).length;
    expect(passCells(off.calls)).toBe(0);
    expect(passCells(on.calls)).toBeGreaterThan(0);
  });

  it('outlines obstacle footprints in its overlay color only when that overlay is on', () => {
    const off = createRecorder();
    const on = createRecorder();

    renderPlayground(off.ctx, { ...OK_VIEW, state: { ...OK_VIEW.state, overlay: 'off' } }, VIEWPORT);
    renderPlayground(on.ctx, { ...OK_VIEW, state: { ...OK_VIEW.state, overlay: 'footprints' } }, VIEWPORT);

    const outlineStrokes = (calls: RecordedCall[]) =>
      calls.filter((c) => c.method === 'stroke' && c.strokeStyle === PLAYGROUND_COLORS.footprintOutline).length;
    expect(outlineStrokes(off.calls)).toBe(0);
    expect(outlineStrokes(on.calls)).toBeGreaterThan(0);
  });

  it('highlights the selected theme with a fill distinct from the unselected one', () => {
    const { ctx, calls } = createRecorder();

    renderPlayground(ctx, { ...OK_VIEW, state: { theme: 'harbor', seed: 7, overlay: 'off' } }, VIEWPORT);

    const fillAt = (region: PlaygroundRegion): string | undefined => {
      const button = playgroundLayout(VIEWPORT).find((b) => regionsEqual(b.region, region));
      if (button === undefined) return undefined;
      const { rect } = button;
      return calls.find(
        (c) => c.method === 'fillRect' && c.args[0] === rect.x && c.args[1] === rect.y && c.args[2] === rect.width && c.args[3] === rect.height,
      )?.fillStyle;
    };

    const selected = fillAt({ kind: 'theme', theme: 'harbor' });
    const unselected = fillAt({ kind: 'theme', theme: 'freight-yard' });
    expect(selected).not.toBe(unselected);
  });
});
