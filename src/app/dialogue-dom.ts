/**
 * The dialogue box's DOM binder: writes a {@link DialogueView} onto a box in the HUD's
 * under-bar and shows a veil over the field while an order is open. All decisions are
 * the {@link DialogueDirector}'s; authored text goes through `textContent`.
 */
import portraits from '../../public/art/portraits/manifest.json';
import { DIALOGUE_SETTINGS_KEY, parseDialogueSettings, serializeDialogueSettings } from './dialogue';
import type { DialogueSettings, DialogueSpeaker, DialogueView } from './dialogue';
import { assetUrl } from './deploy';
import './dialogue.css';

export interface DialogueBox {
  update(view: DialogueView | null): void;
  /** Where the box shows on screen, or null while nobody speaks (its slot is empty). */
  shownRect(): DOMRect | null;
  /** Take the box and veil out of the HUD (the match is over or quit). */
  remove(): void;
}

/** The campaign cast, keyed by portrait id, with portrait URLs under `base`. */
export function dialogueCast(base: string): Record<string, DialogueSpeaker> {
  return Object.fromEntries(Object.entries(portraits).map(([id, p]) => [id, { name: p.name, portrait: assetUrl(base, p.src), enemy: p.enemy }]));
}

export function loadDialogueSettings(): DialogueSettings {
  let raw: string | null = null;
  try { raw = localStorage.getItem(DIALOGUE_SETTINGS_KEY); } catch { /* storage blocked: defaults */ }
  return parseDialogueSettings(raw);
}

function saveDialogueSettings(settings: DialogueSettings): void {
  try { localStorage.setItem(DIALOGUE_SETTINGS_KEY, serializeDialogueSettings(settings)); } catch { /* session only */ }
}

const TOUCH = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * Mount the box (first in the under-bar, so loss alerts sit below it) and the veil. The
 * veil and Space / Enter call `onAdvance` while an order is open. Space and Enter
 * also advance an open order when a HUD button has focus.
 */
export function mountDialogueBox(root: HTMLElement, onAdvance: () => void, isBlocking: () => boolean): DialogueBox {
  const underbar = root.querySelector<HTMLElement>('.hud-underbar') ?? root;
  const veil = document.createElement('div');
  veil.className = 'dialogue-veil';
  veil.hidden = true;
  veil.setAttribute('aria-hidden', 'true');
  const box = document.createElement('div');
  box.className = 'dialogue dialogue--silent';
  box.innerHTML = `<img class="dialogue-portrait" alt="" width="60" height="60" decoding="async" hidden>
    <span class="dialogue-name" aria-hidden="true"></span><p class="dialogue-text" aria-hidden="true"></p><span class="dialogue-prompt" aria-hidden="true" hidden></span>
    <span class="hud-sr" role="status" aria-live="polite" aria-atomic="true"></span>`;
  const portrait = box.querySelector<HTMLImageElement>('.dialogue-portrait')!;
  portrait.addEventListener('error', () => { portrait.hidden = true; });
  const name = box.querySelector<HTMLElement>('.dialogue-name')!;
  const text = box.querySelector<HTMLElement>('.dialogue-text')!;
  const prompt = box.querySelector<HTMLElement>('.dialogue-prompt')!;
  const spoken = box.querySelector<HTMLElement>('.hud-sr')!;
  root.prepend(veil);
  underbar.prepend(box);

  /**
   * The view last drawn; null after a press lifts the veil, so whatever comes next redraws,
   * including no line at all (an empty signature), which would otherwise match and leave the
   * closed order's box on screen.
   */
  let last: string | null = '';
  const showPaused = (paused: boolean) => {
    veil.hidden = !paused;
  };
  const press = (e: Event) => {
    if (!isBlocking()) return;
    e.preventDefault();
    e.stopPropagation();
    onAdvance();
    // Lift the veil on the tap that ends the pause, not a frame later, so the next press reaches the map.
    if (!isBlocking()) {
      showPaused(false);
      last = null;
    }
  };
  veil.addEventListener('pointerdown', press);
  // iOS ignores touch-action for edge swipes and pull-to-refresh; the canvas cancels them the same way.
  veil.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  /** The key whose keydown continued an order: its repeats and keyup must not click a focused button. */
  let continuedWith: string | null = null;
  const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && e.target.closest('input, select, textarea, [contenteditable]') !== null;
  const swallow = (e: KeyboardEvent) => { e.preventDefault(); e.stopPropagation(); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    // Holding the key that closed the order must not go on to press whatever has focus.
    if (e.repeat && e.key === continuedWith) { swallow(e); return; }
    if (!e.repeat) continuedWith = null;
    if (typing(e) || !isBlocking()) return;
    continuedWith = e.key;
    if (!e.repeat) press(e);
    else swallow(e);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    // A focused button clicks on Space's keyup: not for the key that continued an order, nor
    // for a Space pressed before an order opened and let go under it.
    if (e.key === continuedWith) { continuedWith = null; swallow(e); return; }
    if (e.key === ' ' && isBlocking() && !typing(e)) swallow(e);
  };
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);

  return {
    update(view) {
      const blocking = view?.blocking === true;
      const sig = view === null ? '' : `${view.speaker}|${view.shown}|${view.blocking}|${view.line}/${view.lines}|${view.order}`;
      if (sig === last) return;
      last = sig;
      showPaused(blocking);
      box.className = view === null ? 'dialogue dialogue--silent'
        : `dialogue ${view.order ? 'dialogue--order' : 'dialogue--chatter'}${view.blocking ? ' dialogue--blocking' : ''}${view.enemy ? ' dialogue--enemy' : ''}`;
      if (view === null) return;
      if (view.portrait === null) portrait.hidden = true;
      else if (portrait.getAttribute('src') !== view.portrait) {
        portrait.hidden = false;
        portrait.src = view.portrait;
      }
      const said = `${view.name}: ${view.text}`;
      if (spoken.textContent !== said) spoken.textContent = said;
      name.textContent = view.name;
      text.textContent = view.shown;
      prompt.hidden = !view.blocking;
      const more = view.line < view.lines ? 'read on' : 'continue';
      prompt.textContent = view.blocking ? `${TOUCH ? 'Tap' : 'Click or press Space'} to ${more} ▸` : '';
    },
    shownRect() {
      return box.classList.contains('dialogue--silent') ? null : box.getBoundingClientRect();
    },
    remove() {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKeyUp, true);
      veil.remove();
      box.remove();
    },
  };
}

const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H9l-4 3.5V16H4z"/><path d="M10 8.5v4M14 8.5v4"/></svg>';

/**
 * Add the "pause for orders" toggle under the campaign speed control (top left, clear of
 * the bottom corners' strip and buttons); returns the setting now.
 */
export function mountDialogueToggle(root: HTMLElement, onChange: (settings: DialogueSettings) => void): { settings: DialogueSettings; remove(): void } {
  let settings = loadDialogueSettings();
  root.querySelector('.dialogue-toggle')?.remove();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dialogue-toggle hud-control';
  button.innerHTML = `${PAUSE_ICON}<span class="dialogue-toggle-label"></span>`;
  const label = button.querySelector<HTMLElement>('.dialogue-toggle-label')!;
  const paint = () => {
    button.setAttribute('aria-pressed', String(settings.pauseForOrders));
    button.setAttribute('aria-label', 'Pause for orders');
    button.title = settings.pauseForOrders ? 'Keep playing during orders' : 'Pause for orders';
    label.textContent = settings.pauseForOrders ? 'Pause' : 'No pause';
  };
  button.addEventListener('click', () => {
    settings = { pauseForOrders: !settings.pauseForOrders };
    saveDialogueSettings(settings);
    paint();
    onChange(settings);
  });
  paint();
  root.appendChild(button);
  return { settings, remove: () => button.remove() };
}
