/**
 * Fullscreen on phones: a HUD toggle, automatic fullscreen on the first touch tap, a
 * landscape lock where the browser allows it, and on iPhone Safari (no element
 * Fullscreen API) a one-time hint to add the game to the home screen instead. The
 * decisions live in `FullscreenPolicy`; this file is the browser boundary.
 */

import { FullscreenPolicy } from './fullscreen-policy';

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type LockableOrientation = ScreenOrientation & { lock?: (orientation: string) => Promise<void> };

const EXITED_KEY = 'dots.fullscreen.exited';
const HINT_KEY = 'dots.fullscreen.homeScreenHintDismissed';

const doc = document as WebkitDocument;
const root = document.documentElement as WebkitElement;

function isFullscreen(): boolean {
  return (doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null) !== null;
}

function fullscreenSupported(): boolean {
  const request = typeof root.requestFullscreen === 'function' || typeof root.webkitRequestFullscreen === 'function';
  return request && (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false) === true;
}

function standalone(): boolean {
  return window.matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Storage can throw (private mode, blocked cookies); losing a remembered choice is harmless. */
function readFlag(storage: () => Storage, key: string): boolean {
  try { return storage().getItem(key) === '1'; } catch { return false; }
}
function writeFlag(storage: () => Storage, key: string, on: boolean): void {
  try {
    if (on) storage().setItem(key, '1');
    else storage().removeItem(key);
  } catch { /* not remembered */ }
}

async function enter(): Promise<void> {
  try {
    if (typeof root.requestFullscreen === 'function') await root.requestFullscreen({ navigationUI: 'hide' });
    else await root.webkitRequestFullscreen?.();
  } catch {
    // Refused (no user activation yet, or the browser said no): the next tap tries again.
    return;
  }
  // Only phones in fullscreen allow the lock; everywhere else it rejects, which is fine.
  await (screen.orientation as LockableOrientation | undefined)?.lock?.('landscape').catch(() => undefined);
}

async function exit(): Promise<void> {
  try {
    if (typeof doc.exitFullscreen === 'function') await doc.exitFullscreen();
    else await doc.webkitExitFullscreen?.();
  } catch { /* already out */ }
}

/**
 * Wire fullscreen into the page: mount the toggle in the HUD top bar (before MENU),
 * listen for touch taps and fullscreen changes, and show the iPhone hint if it applies.
 * `onChange` runs after every fullscreen change (and a frame later, once layout has
 * settled) so the canvas can resize.
 */
export function setupFullscreen(hudRoot: HTMLElement, onChange: () => void): void {
  const policy = new FullscreenPolicy({
    supported: fullscreenSupported(),
    standalone: standalone(),
    touch: window.matchMedia('(any-pointer: coarse)').matches,
    hintDismissed: readFlag(() => localStorage, HINT_KEY),
    exitedEarlier: readFlag(() => sessionStorage, EXITED_KEY),
  });

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hud-btn hud-icon-btn hud-fullscreen';
  button.hidden = !policy.buttonVisible;
  const paint = () => {
    const on = isFullscreen();
    button.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
    button.title = on ? 'Exit fullscreen' : 'Fullscreen';
    button.innerHTML = `<svg class="hud-ico"><use href="#i-${on ? 'fullscreen-exit' : 'fullscreen'}" /></svg>`;
  };
  paint();
  button.addEventListener('click', () => {
    if (policy.pressButton(isFullscreen()) === 'enter') {
      writeFlag(() => sessionStorage, EXITED_KEY, false);
      void enter();
    } else {
      void exit();
    }
    button.blur();
  });
  const topbar = hudRoot.querySelector('.hud-topbar');
  topbar?.insertBefore(button, topbar.querySelector('.hud-menu'));

  // Touch `pointerup` carries user activation (touch `pointerdown` does not). Bubble phase, so
  // the canvas has already committed the tap's order before the resize that fullscreen causes.
  // A tap on a control keeps its activation for the control's own action (copying a room link).
  document.addEventListener('pointerup', (event) => {
    const onControl = event.target instanceof Element && event.target.closest('button, a, input, select, textarea, summary') !== null;
    if (!onControl && policy.shouldAutoEnter(event.pointerType, isFullscreen())) void enter();
  });

  const changed = () => {
    policy.changed(isFullscreen());
    writeFlag(() => sessionStorage, EXITED_KEY, policy.optedOut);
    paint();
    onChange();
    requestAnimationFrame(onChange);
  };
  document.addEventListener('fullscreenchange', changed);
  document.addEventListener('webkitfullscreenchange', changed);

  if (policy.hintVisible) {
    const hint = document.createElement('div');
    hint.className = 'home-screen-hint';
    hint.setAttribute('role', 'note');
    hint.innerHTML = '<span>On iPhone, tap <b>Share</b>, then <b>Add to Home Screen</b>. Open Dots from the new icon to play in full screen.</span><button type="button" aria-label="Dismiss">×</button>';
    hint.querySelector('button')!.addEventListener('click', () => {
      policy.dismissHint();
      writeFlag(() => localStorage, HINT_KEY, true);
      hint.remove();
    });
    document.body.appendChild(hint);
  }
}
