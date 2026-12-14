import { describe, expect, it } from 'vitest';
import { hitTestLobby, lobbyLayout, renderLobby } from './lobby';
import type { LobbyView } from './lobby';
import type { HudSurface } from './hud';

/**
 * A recording lobby surface: it satisfies the render layer's minimal
 * {@link HudSurface} and captures every text draw, so a test can read what a
 * screen says without a real canvas or browser.
 */
function createRecorder(): { ctx: HudSurface; texts: string[] } {
  const texts: string[] = [];
  let fillStyle = '';
  let font = '';
  let textAlign = '';
  let textBaseline = '';
  const ctx: HudSurface = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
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
    fillText: (text) => {
      texts.push(text);
    },
    fillRect: () => {},
  };
  return { ctx, texts };
}

const VIEWPORT = { width: 800, height: 400 };

/** Lowercased concatenation of everything a screen draws. */
function copyOf(view: LobbyView): string {
  const { ctx, texts } = createRecorder();
  renderLobby(ctx, view, VIEWPORT);
  return texts.map((t) => t.toLowerCase()).join(' ');
}

/** The center of a rect, for hit-testing a laid-out button. */
function center(rect: { x: number; y: number; width: number; height: number }): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

describe('renderLobby', () => {
  it('shows the host their room code while they wait for an opponent', () => {
    expect(copyOf({ screen: 'hosting', code: 'CFGH' })).toContain('cfgh');
  });

  it('still shows the room code once an opponent has joined and the host can start', () => {
    expect(copyOf({ screen: 'ready', code: 'CFGH' })).toContain('cfgh');
  });

  it.each([
    ['not-found', /code/, /check/],
    ['full', /full/, /another room/],
    ['started', /started/, /another room/],
  ] as const)('explains why a join failed (%s) and how to retry', (reason, cause, action) => {
    const text = copyOf({ screen: 'error', reason });
    expect(text).toMatch(cause);
    expect(text).toMatch(action);
  });
});

describe('lobbyLayout / hitTestLobby', () => {
  it('lets the host start the match only once an opponent has joined', () => {
    const hostingHasBegin = lobbyLayout({ screen: 'hosting', code: 'CFGH' }, VIEWPORT).some((b) => b.action === 'begin');
    const readyHasBegin = lobbyLayout({ screen: 'ready', code: 'CFGH' }, VIEWPORT).some((b) => b.action === 'begin');

    expect(hostingHasBegin).toBe(false);
    expect(readyHasBegin).toBe(true);
  });

  it('offers a share control on the host screens and resolves a tap on it', () => {
    for (const view of [{ screen: 'hosting', code: 'CFGH' }, { screen: 'ready', code: 'CFGH' }] as LobbyView[]) {
      const share = lobbyLayout(view, VIEWPORT).find((b) => b.action === 'share');
      expect(share).toBeDefined();
      expect(hitTestLobby(view, VIEWPORT, center(share!.rect))).toBe('share');
    }
  });

  it('resolves the center of every laid-out button back to its own action', () => {
    for (const view of [{ screen: 'hosting', code: 'CFGH' }, { screen: 'ready', code: 'CFGH' }] as LobbyView[]) {
      for (const button of lobbyLayout(view, VIEWPORT)) {
        expect(hitTestLobby(view, VIEWPORT, center(button.rect))).toBe(button.action);
      }
    }
  });

  it('keeps every button inside the viewport, even a short one where the stack must be nudged up', () => {
    // A short viewport forces the on-screen clamp to fire (the 0.62-height start would
    // otherwise push the two-button stack off the bottom).
    for (const viewport of [VIEWPORT, { width: 800, height: 120 }]) {
      for (const button of lobbyLayout({ screen: 'ready', code: 'CFGH' }, viewport)) {
        expect(button.rect.x).toBeGreaterThanOrEqual(0);
        expect(button.rect.y).toBeGreaterThanOrEqual(0);
        expect(button.rect.x + button.rect.width).toBeLessThanOrEqual(viewport.width);
        expect(button.rect.y + button.rect.height).toBeLessThanOrEqual(viewport.height);
      }
    }
  });

  it('returns null for a tap on a screen with no controls', () => {
    expect(hitTestLobby({ screen: 'connecting' }, VIEWPORT, { x: 400, y: 200 })).toBeNull();
    expect(hitTestLobby({ screen: 'joining' }, VIEWPORT, { x: 400, y: 200 })).toBeNull();
  });
});
