/** Sound, music and shake toggles in the match menu, persisted in local storage. */
import { FX_STORAGE_KEY, parseFxPrefs, serializeFxPrefs, type FxPrefs } from './fx-settings';

let sessionPrefs: FxPrefs | undefined;

/** Load the settings from this browser (defaults if storage is unavailable). */
export function loadFxPrefs(): FxPrefs {
  if (sessionPrefs) return sessionPrefs;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raw: string | null = null;
  try { raw = localStorage.getItem(FX_STORAGE_KEY); } catch { /* storage blocked: use defaults */ }
  return parseFxPrefs(raw, reduced);
}

export function saveFxPrefs(prefs: FxPrefs): void {
  try {
    localStorage.setItem(FX_STORAGE_KEY, serializeFxPrefs(prefs));
    sessionPrefs = undefined;
  } catch { sessionPrefs = prefs; }
}

const SOUND_ON_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>';
const SOUND_OFF_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>';
const SHAKE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="8" y="5" width="8" height="14" rx="1.5"/><path d="M4.5 8.5v7M19.5 8.5v7M2 10.5v3M22 10.5v3"/></svg>';

/**
 * Add the settings cluster to the HUD root (once; later calls reuse it) and call
 * `onChange` with the new settings after every toggle. Returns the current settings.
 */
export function mountFxControls(root: HTMLElement, onChange: (prefs: FxPrefs) => void): FxPrefs {
  let prefs = loadFxPrefs();
  let cluster = root.querySelector<HTMLElement>('.fx-controls');
  if (cluster === null) {
    cluster = document.createElement('div');
    cluster.className = 'fx-controls';
    root.appendChild(cluster);
  }
  cluster.replaceChildren();
  const sound = document.createElement('button');
  sound.type = 'button';
  sound.className = 'hud-btn hud-icon-btn fx-sound';
  const paintSound = () => {
    sound.innerHTML = prefs.muted ? SOUND_OFF_ICON : SOUND_ON_ICON;
    sound.setAttribute('aria-pressed', String(!prefs.muted));
    sound.setAttribute('aria-label', 'Sound');
    sound.title = prefs.muted ? 'Turn sound on' : 'Turn sound off';
  };
  sound.addEventListener('click', () => {
    prefs = { ...prefs, muted: !prefs.muted };
    saveFxPrefs(prefs);
    paintSound();
    onChange(prefs);
  });
  paintSound();
  cluster.appendChild(sound);
  const music = document.createElement('button');
  music.type = 'button';
  music.className = 'hud-btn hud-icon-btn fx-music';
  music.setAttribute('aria-label', 'Music');
  music.title = 'Music';
  const paintMusic = () => {
    music.setAttribute('aria-pressed', String(prefs.music));
    music.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 17V6l11-3v11M9 10l11-3"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="17" cy="15" rx="3" ry="2.5"/>${prefs.music ? '' : '<path d="M3 3l18 18"/>'}</svg>`;
  };
  music.addEventListener('click', () => {
    prefs = { ...prefs, music: !prefs.music };
    saveFxPrefs(prefs);
    paintMusic();
    onChange(prefs);
  });
  paintMusic();
  cluster.appendChild(music);
  const shake = document.createElement('button');
  shake.type = 'button';
  shake.className = 'hud-btn hud-icon-btn fx-shake';
  shake.innerHTML = SHAKE_ICON;
  const paint = () => {
    shake.setAttribute('aria-pressed', String(prefs.shake));
    shake.setAttribute('aria-label', 'Screen shake');
    shake.title = prefs.shake ? 'Turn screen shake off' : 'Turn screen shake on';
    shake.style.opacity = prefs.shake ? '1' : '0.45';
  };
  shake.addEventListener('click', () => {
    prefs = { ...prefs, shake: !prefs.shake };
    saveFxPrefs(prefs);
    paint();
    onChange(prefs);
  });
  paint();
  cluster.appendChild(shake);
  return prefs;
}
