import { describe, expect, it } from 'vitest';
import { INITIAL_NAV, navigate } from './navigation';
import type { NavState } from './navigation';

const home: NavState = INITIAL_NAV;

describe('main menu navigation', () => {
  it('opens on the home screen with Quick Start focused', () => {
    expect(home.screen).toBe('home');
    expect(home.focus).toBe('quick');
    expect(navigate(home, { kind: 'key', key: 'Enter' }).effect).toEqual({ kind: 'quick' });
  });

  it('ArrowDown walks Quick Start, Campaign, Play vs AI, Multiplayer, How to play, Settings and wraps', () => {
    let state = home;
    const seen = [state.focus];
    for (let i = 0; i < 6; i++) {
      state = navigate(state, { kind: 'key', key: 'ArrowDown' }).state;
      seen.push(state.focus);
    }
    expect(seen).toEqual(['quick', 'campaign', 'solo', 'online', 'guide', 'settings', 'quick']);
  });

  it('moves focus down and up through the home entries, wrapping at the ends', () => {
    const down = navigate(home, { kind: 'key', key: 'ArrowDown' });
    expect(down.state.focus).toBe('campaign');
    const up = navigate(home, { kind: 'key', key: 'ArrowUp' });
    expect(up.state.focus).toBe('settings');
  });

  it('Enter selects the focused entry', () => {
    const focused = navigate(home, { kind: 'key', key: 'ArrowDown' }).state;
    const r = navigate(focused, { kind: 'key', key: 'Enter' });
    expect(r.effect).toEqual({ kind: 'campaign' });
  });

  it('Play vs AI and Multiplayer open their own screens', () => {
    for (const screen of ['solo', 'online'] as const) {
      const r = navigate(home, { kind: 'select', entry: screen });
      expect(r.state.screen).toBe(screen);
      expect(r.effect).toEqual({ kind: 'screen', screen });
    }
  });

  it('Campaign hands off to the campaign without changing menu screens', () => {
    const r = navigate(home, { kind: 'select', entry: 'campaign' });
    expect(r.effect).toEqual({ kind: 'campaign' });
    expect(r.state.screen).toBe('home');
  });

  it('How to play and Settings open a panel over home, and Escape closes it', () => {
    const opened = navigate(home, { kind: 'select', entry: 'guide' });
    expect(opened.state.panel).toBe('guide');
    const closed = navigate(opened.state, { kind: 'key', key: 'Escape' });
    expect(closed.state.panel).toBeNull();
    expect(closed.state.screen).toBe('home');
    expect(closed.state.focus).toBe('guide');
    expect(navigate(home, { kind: 'select', entry: 'settings' }).state.panel).toBe('settings');
  });

  it('Back and Escape return from a mode screen to home, focused on the entry that opened it', () => {
    const online = navigate(home, { kind: 'select', entry: 'online' }).state;
    for (const action of [{ kind: 'back' as const }, { kind: 'key' as const, key: 'Escape' }]) {
      const r = navigate(online, action);
      expect(r.state.screen).toBe('home');
      expect(r.state.focus).toBe('online');
      expect(r.effect).toEqual({ kind: 'screen', screen: 'home' });
    }
  });

  it('Escape and Back on the home screen do nothing', () => {
    for (const action of [{ kind: 'back' as const }, { kind: 'key' as const, key: 'Escape' }]) {
      const r = navigate(home, action);
      expect(r.state).toEqual(home);
      expect(r.effect).toEqual({ kind: 'none' });
    }
  });

  it('arrow keys on a mode screen leave the home focus alone', () => {
    const solo = navigate(home, { kind: 'select', entry: 'solo' }).state;
    const r = navigate(solo, { kind: 'key', key: 'ArrowDown' });
    expect(r.state).toEqual(solo);
    expect(r.effect).toEqual({ kind: 'none' });
  });
});
