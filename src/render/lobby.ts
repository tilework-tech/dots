/**
 * The pre-match lobby overlay: the screen shown before a match begins, driving the
 * private-room flow. A host sees their room code and a SHARE control while they wait
 * for an opponent, then a START control once one joins; a joiner sees a "waiting for
 * the host" screen; a failed join or a lost connection shows a plainspoken recovery
 * screen. It fills the same purpose the mid-match HUD banner serves — telling the
 * player what is happening — but at the other end of the match lifecycle.
 *
 * Like the rest of the render layer these are pure functions of plain data, drawn
 * through the minimal {@link HudSurface} structural interface (text + filled rects),
 * so they need no DOM types and are testable without a browser. {@link lobbyLayout}
 * is the single source of truth for the tappable controls: both {@link renderLobby}
 * (to draw) and {@link hitTestLobby} (to resolve a tap) derive from it, so what is
 * drawn and what is tappable can never diverge. It paints an opaque full-viewport
 * background because there is no live frame behind it.
 */

import type { Viewport } from './camera';
import { COLORS } from './colors';
import type { HudSurface } from './hud';
import type { Rect } from './menu';

/** Why a join failed — mirrors the server's refusal reasons, for reason-specific copy. */
export type LobbyErrorReason = 'not-found' | 'full' | 'started';

/** The pre-match screen to show, with whatever data that screen needs to draw. */
export type LobbyView =
  | { screen: 'connecting' }
  | { screen: 'hosting'; code: string }
  | { screen: 'ready'; code: string }
  | { screen: 'joining' }
  | { screen: 'error'; reason: LobbyErrorReason }
  | { screen: 'disconnected' };

/** What tapping a lobby control does: the host launches the match, or shares the link. */
export type LobbyAction = 'begin' | 'share';

/** A laid-out lobby control: which action it triggers, where it sits, and its label. */
export interface LobbyButton {
  action: LobbyAction;
  rect: Rect;
  label: string;
}

/** Title/subtitle font sizes as a fraction of viewport height. */
const TITLE_FONT_FRACTION = 0.12;
const SUBTITLE_FONT_FRACTION = 0.045;
/** Where the title and subtitle sit vertically (fractions of viewport height). */
const TITLE_Y_FRACTION = 0.3;
const SUBTITLE_Y_FRACTION = 0.44;
/** A button's label size as a fraction of the button's own height. */
const LABEL_FONT_FRACTION = 0.4;

/** Button size and the top of the control stack, as viewport fractions with bounds. */
const BUTTON_HEIGHT_FRACTION = 0.12;
const MIN_BUTTON_HEIGHT = 48;
const MAX_BUTTON_HEIGHT = 96;
const BUTTON_WIDTH_FRACTION = 0.6;
const MIN_BUTTON_WIDTH = 200;
const MAX_BUTTON_WIDTH = 520;
const GAP_FRACTION = 0.03;
const MIN_GAP = 12;
const MAX_GAP = 32;
const STACK_TOP_FRACTION = 0.62;

/** Human-readable labels for the lobby controls. */
const LOBBY_LABELS: Record<LobbyAction, string> = {
  begin: 'START MATCH',
  share: 'COPY LINK',
};

/** Reason-specific copy for a failed join. */
const ERROR_COPY: Record<LobbyErrorReason, string> = {
  'not-found': 'We couldn’t find that room. Check the code.',
  full: 'This room is full. Try another room.',
  started: 'The match has started. Try another room.',
};

function clamp(min: number, value: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** The title and subtitle a screen shows. For the host screens the title is the code. */
export function lobbyCopy(view: LobbyView): { title: string; subtitle: string } {
  switch (view.screen) {
    case 'connecting':
      return { title: 'Multiplayer', subtitle: 'Dots is connecting to the server.' };
    case 'hosting':
      return { title: view.code, subtitle: 'Send your friend the room code or a link.' };
    case 'ready':
      return { title: view.code, subtitle: 'Your opponent joined. Start when you’re ready.' };
    case 'joining':
      return { title: 'You’re in', subtitle: 'The host will start the match.' };
    case 'error':
      return { title: 'Can’t join', subtitle: ERROR_COPY[view.reason] };
    case 'disconnected':
      return { title: 'Connection lost', subtitle: 'Go back to the menu and try again.' };
  }
}

/** Which controls a screen offers: the host can start only once ready, and can share. */
function lobbyActions(view: LobbyView): LobbyAction[] {
  switch (view.screen) {
    case 'ready':
      return ['begin', 'share'];
    case 'hosting':
      return ['share'];
    default:
      return [];
  }
}

/**
 * Lay out the lobby's tappable controls for a viewport: a centered vertical stack in
 * the lower half (the title/subtitle own the top). Sizes are viewport fractions
 * clamped to absolute touch-target bounds, and the stack is nudged up so it stays
 * fully on-screen on short viewports. Pure and deterministic.
 */
export function lobbyLayout(view: LobbyView, viewport: Viewport): LobbyButton[] {
  const actions = lobbyActions(view);
  if (actions.length === 0) return [];

  const { width: w, height: h } = viewport;
  const bh = Math.round(clamp(MIN_BUTTON_HEIGHT, h * BUTTON_HEIGHT_FRACTION, MAX_BUTTON_HEIGHT));
  const bw = Math.round(clamp(MIN_BUTTON_WIDTH, w * BUTTON_WIDTH_FRACTION, MAX_BUTTON_WIDTH));
  const gap = Math.round(clamp(MIN_GAP, h * GAP_FRACTION, MAX_GAP));
  const bx = Math.round((w - bw) / 2);

  const stackHeight = actions.length * bh + (actions.length - 1) * gap;
  let y = Math.max(0, Math.min(Math.round(h * STACK_TOP_FRACTION), h - stackHeight));

  const buttons: LobbyButton[] = [];
  for (const action of actions) {
    buttons.push({ action, rect: { x: bx, y, width: bw, height: bh }, label: LOBBY_LABELS[action] });
    y += bh + gap;
  }
  return buttons;
}

/**
 * Resolve a tap to the lobby action it lands on, or `null` if it misses every
 * control. Uses the same layout the renderer draws and half-open bounds `[x, x+w)`.
 */
export function hitTestLobby(view: LobbyView, viewport: Viewport, point: { x: number; y: number }): LobbyAction | null {
  for (const { action, rect } of lobbyLayout(view, viewport)) {
    if (
      point.x >= rect.x &&
      point.x < rect.x + rect.width &&
      point.y >= rect.y &&
      point.y < rect.y + rect.height
    ) {
      return action;
    }
  }
  return null;
}

/** Draw a line of horizontally centered lobby text in the HUD text color. */
function drawCentered(ctx: HudSurface, text: string, x: number, y: number, font: string): void {
  ctx.font = font;
  ctx.fillStyle = COLORS.hudText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

/**
 * Draw the pre-match lobby over the full viewport: an opaque background, the screen's
 * title (the room code, on the host screens) and subtitle, and its tappable controls
 * — the START button (the host's, once ready) filled in the team color to draw the
 * eye, the SHARE button in the neutral panel fill. All sizes derive from the viewport
 * height so the screen stays proportioned on any phone.
 */
export function renderLobby(ctx: HudSurface, view: LobbyView, viewport: Viewport): void {
  const { width, height } = viewport;
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, width, height);

  const { title, subtitle } = lobbyCopy(view);
  drawCentered(ctx, title, width / 2, height * TITLE_Y_FRACTION, `${Math.round(height * TITLE_FONT_FRACTION)}px sans-serif`);
  drawCentered(ctx, subtitle, width / 2, height * SUBTITLE_Y_FRACTION, `${Math.round(height * SUBTITLE_FONT_FRACTION)}px sans-serif`);

  for (const { action, rect, label } of lobbyLayout(view, viewport)) {
    ctx.fillStyle = action === 'begin' ? COLORS.teamA : COLORS.obstacle;
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    drawCentered(ctx, label, rect.x + rect.width / 2, rect.y + rect.height / 2, `${Math.round(rect.height * LABEL_FONT_FRACTION)}px sans-serif`);
  }
}
