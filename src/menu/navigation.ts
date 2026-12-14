/**
 * The main menu's screens and keyboard model, as a pure reducer: which screen shows
 * (home, Play vs AI, Multiplayer), which home entry has focus, and which side panel
 * (How to play, Settings) is open. The DOM in `app/table/menu-dom.ts` renders the state
 * and performs the returned effect (switching screens, opening the campaign).
 */

export type HomeEntry = 'quick' | 'campaign' | 'solo' | 'online' | 'guide' | 'settings';
export type MenuScreen = 'home' | 'solo' | 'online';
export type MenuPanel = 'guide' | 'settings';

/** Home entries in the order the column lists them. */
export const HOME_ENTRIES: readonly HomeEntry[] = ['quick', 'campaign', 'solo', 'online', 'guide', 'settings'];

export interface NavState {
  screen: MenuScreen;
  focus: HomeEntry;
  panel: MenuPanel | null;
}

export type NavAction =
  | { kind: 'select'; entry: HomeEntry }
  | { kind: 'back' }
  | { kind: 'key'; key: string };

export type NavEffect =
  | { kind: 'none' }
  | { kind: 'quick' | 'campaign' }
  | { kind: 'screen'; screen: MenuScreen };

export const INITIAL_NAV: NavState = Object.freeze({ screen: 'home', focus: 'quick', panel: null });

const NONE: NavEffect = { kind: 'none' };

function select(state: NavState, entry: HomeEntry): { state: NavState; effect: NavEffect } {
  switch (entry) {
    case 'quick':
    case 'campaign':
      return { state: { ...state, focus: entry, panel: null }, effect: { kind: entry } };
    case 'solo':
    case 'online':
      return { state: { screen: entry, focus: entry, panel: null }, effect: { kind: 'screen', screen: entry } };
    case 'guide':
    case 'settings':
      return { state: { ...state, focus: entry, panel: state.panel === entry ? null : entry }, effect: NONE };
  }
}

function back(state: NavState): { state: NavState; effect: NavEffect } {
  if (state.panel !== null) return { state: { ...state, panel: null }, effect: NONE };
  if (state.screen === 'home') return { state, effect: NONE };
  return { state: { screen: 'home', focus: state.screen, panel: null }, effect: { kind: 'screen', screen: 'home' } };
}

function step(state: NavState, by: number): NavState {
  const i = HOME_ENTRIES.indexOf(state.focus);
  return { ...state, focus: HOME_ENTRIES[(i + by + HOME_ENTRIES.length) % HOME_ENTRIES.length]! };
}

export function navigate(state: NavState, action: NavAction): { state: NavState; effect: NavEffect } {
  if (action.kind === 'select') return select(state, action.entry);
  if (action.kind === 'back') return back(state);
  switch (action.key) {
    case 'Escape':
    case 'Backspace':
      return back(state);
    case 'ArrowDown':
      return { state: state.screen === 'home' ? step(state, 1) : state, effect: NONE };
    case 'ArrowUp':
      return { state: state.screen === 'home' ? step(state, -1) : state, effect: NONE };
    case 'Enter':
    case ' ':
      return state.screen === 'home' ? select(state, state.focus) : { state, effect: NONE };
    default:
      return { state, effect: NONE };
  }
}
