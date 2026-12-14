/**
 * The player's game-feel settings (screen shake, sound, music) and how they are saved. The browser
 * side — `localStorage` and the in-match toggle — is in `fx-controls-dom.ts`.
 */

/** Where the settings are saved. */
export const FX_STORAGE_KEY = 'dots.fx';

export interface FxPrefs {
  /** Screen shake on big moments (kill bursts, captures, the result). */
  shake: boolean;
  /** All game sound off. */
  muted: boolean;
  music: boolean;
}

/**
 * Read saved settings. Unsaved or unreadable fields take the defaults: shake is on
 * unless the system asks for reduced motion.
 */
export function parseFxPrefs(raw: string | null, reducedMotion: boolean): FxPrefs {
  const defaults: FxPrefs = { shake: !reducedMotion, muted: false, music: true };
  if (raw === null) return defaults;
  let saved: unknown;
  try { saved = JSON.parse(raw); } catch { return defaults; }
  if (typeof saved !== 'object' || saved === null) return defaults;
  const { shake, muted, music } = saved as Partial<FxPrefs>;
  return {
    shake: typeof shake === 'boolean' ? shake : defaults.shake,
    muted: typeof muted === 'boolean' ? muted : defaults.muted,
    music: typeof music === 'boolean' ? music : defaults.music,
  };
}

export function serializeFxPrefs(prefs: FxPrefs): string {
  return JSON.stringify(prefs);
}
