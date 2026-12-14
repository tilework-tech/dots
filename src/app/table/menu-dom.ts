/**
 * The main menu: a column of ink-on-wood entries on the left (Quick Start, Campaign, Play vs AI,
 * Multiplayer, then How to play and Settings) over the table stage on the right.
 * Screens and keys follow the pure reducer in `menu/navigation.ts`; the camera framing
 * comes from `menu/shots.ts`. Starting a match, opening the campaign and online rooms are
 * the caller's (`app/main.ts`), passed in as callbacks.
 */
import type { Difficulty } from '../../ai/index';
import type { MapData } from '../../core/map';
import type { MatchFog } from '../../core/matchdef';
import type { RoomSetup } from '../../net/lobby';
import { defaultFogFor, FOG_CHOICES, MAP_SIZE_LABELS, parseSeedInput, RANDOM_MAP_ID, rollSeed, unscoutedSheet } from '../map-choice';
import { parseVillageCount, VILLAGE_COUNTS } from '../../core/villages';
import { MAP_SIZES, parseMapSize } from '../../core/procedural/size';
import type { MapSize } from '../../core/procedural/size';
import type { VillageCount } from '../../core/villages';
import { REINFORCEMENT_CHOICES, reinforcementLabel } from '../../core/reinforcements';
import type { ReinforcementChoice } from '../../core/reinforcements';
import { HOME_SHOT, FULL_SHOT, mapToSheet } from '../../menu/shots';
import type { Shot } from '../../menu/shots';
import { INITIAL_NAV, navigate } from '../../menu/navigation';
import { marchAlong } from '../../menu/march';
import type { PathPoint } from '../../menu/march';
import type { TableDot } from './view';
import type { HomeEntry, NavEffect, NavState } from '../../menu/navigation';
import { SOLO_MODES } from '../../menu/menu';
import type { SoloModeId } from '../../menu/menu';
import type { FxPrefs } from '../fx-settings';
import type { SoundKind } from '../sound-cues';
import { TableStage, columnInset } from './stage';
import { createPreviews } from './previews';
import { landingPx } from './reveal';
import type { MatchLanding } from './reveal';
import { previewMove, previewShot } from '../../menu/mode-previews';
import githubLogo from './logos/github.svg';
import noriLogo from './logos/nori.svg';
import jiroLogo from './logos/jiro.svg';
import './menu.css';

export interface MenuMap { id: string; name: string }

export interface MainMenuOptions {
  modes: Record<SoloModeId, string>;
  mode: SoloModeId;
  difficulty: Difficulty;
  /** The reinforcements setting both Play vs AI and a hosted room start with. */
  reinforcements: ReinforcementChoice;
  /** The villages setting both Play vs AI and a hosted room start with. */
  villages: VillageCount;
  maps: (mode: SoloModeId) => readonly MenuMap[];
  mapFor: (mode: SoloModeId) => string;
  /** The real map data of `mode`'s map `mapId`, drawn on the table while it is selected. */
  mapData: (mode: SoloModeId, mapId: string) => MapData;
  /** The random map for `seed`, drawn on the table while Random map is selected. */
  randomMap: (mode: SoloModeId, seed: number, size: MapSize) => MapData;
  mapSize: MapSize;
  onMapSize: (size: MapSize) => void;
  /** The random map's seed the screens open on. */
  seed: number;
  /** The seed changed: `typed` when the player entered it, else a re-roll. */
  onSeed: (seed: number, typed: boolean) => void;
  /** Why the chosen setup cannot start (null when it can). */
  problem: (mode: SoloModeId, mapId: string) => string | null;
  online: boolean;
  frontX: number;
  /** The table is up (3D drawn, or the flat table on its own). */
  onTableReady?: () => void;
  guideHtml: string;
  onGuideOpened: () => void;
  onLink: (cta: 'github' | 'nori_agentic' | 'jiro') => void;
  fx: FxPrefs;
  onFx: (prefs: FxPrefs) => void;
  sound: (kind: SoundKind) => void;
  onMode: (mode: SoloModeId) => void;
  onDifficulty: (difficulty: Difficulty) => void;
  onReinforcements: (choice: ReinforcementChoice) => void;
  onVillages: (count: VillageCount) => void;
  onMap: (mode: SoloModeId, mapId: string) => void;
  onQuickStart: () => void;
  /** Start a match on `mapId`; the table lands on its plan and is handed over in `landing`. */
  onStartSolo: (mode: SoloModeId, mapId: string, landing: MatchLanding, choice: { seed: number; size: MapSize; fog: MatchFog; villages: VillageCount }) => void;
  /**
   * How Campaign leaves: the camera move that starts at the click (`via` for a flight) and
   * how long the column fades before the table is handed on. Default: to the full sheet.
   */
  campaignMove?: () => { to: Shot; via?: Shot; inset?: number; ms: number; handoverMs: number };
  /** Campaign: `stage` is the menu's live table, already moving where `campaignMove` sent it, for the next screen to keep or dispose. */
  onCampaign: (stage: TableStage) => void;
  /** A live table to carry on with (back from the campaign map), already moving to the menu's framing. */
  stage?: TableStage;
  /** Host a room at the chosen reinforcements, map, fog and villages. */
  onCreateRoom: (reinforcements: ReinforcementChoice, setup: RoomSetup) => void;
  onJoinRoom: (code: string) => void;
}

const SOURCE_REPO_URL = 'https://github.com/tilework-tech/dots';

const MOVE_MS = 1100;
const PAN_MS = 900;
/** A move between modes far apart flies out over the map and back in. */
const FLY_MS = 1500;

/** Home: a blue column on the southern road from Millford to the Kingswood, and a red picket across the front. */
const HOME_ROAD: readonly PathPoint[] = ([[590, 436], [700, 431], [786, 426], [868, 446], [905, 452]] as const).map(([x, y]) => {
  const p = mapToSheet(x, y);
  return [p.x, p.y] as const;
});
const PICKET = [[952, 256], [958, 268], [949, 281], [956, 294], [962, 306]].map(([x, y]) => mapToSheet(x!, y!));
function homeDots(now: number): readonly TableDot[] {
  const t = now / 1000;
  const column = marchAlong(HOME_ROAD, { count: 9, spacing: 5.5, speed: 7 }, t).map((p): TableDot => ({ ...p, side: 'a', r: 3 }));
  const picket = PICKET.map((p, i): TableDot => ({ x: p.x + Math.sin(t * 0.7 + i) * 0.8, y: p.y + Math.cos(t * 0.5 + i * 2) * 0.8, side: 'b', r: 3 }));
  return [...column, ...picket];
}

const ENTRY_TEXT = {
  quick: 'Quick Start',
  campaign: 'Campaign',
  solo: 'Play vs AI',
  online: 'Multiplayer',
} as const;

/** The reinforcements picker; one per screen, kept in step with each other. */
const reinforcementsField = (id: string): string =>
  `<label class="reinforcements-field">Reinforcements<select id="${id}" name="reinforcements" data-reinforcements>${REINFORCEMENT_CHOICES.map((c) =>
    `<option value="${c}">${reinforcementLabel(c)}</option>`).join('')}</select></label>`;

/** Random map controls shared by both setup screens. */
const randomFields = `<label class="size-field" hidden>Map size<select name="map-size" data-size>${MAP_SIZES.map(size =>
  `<option value="${size}">${MAP_SIZE_LABELS[size]}</option>`).join('')}</select></label>
  <div class="seed-row" hidden>
    <label class="seed-field">Map number<input name="seed" inputmode="numeric" autocomplete="off" spellcheck="false" data-seed></label>
    <button type="button" class="reroll" data-reroll>New map</button>
  </div>`;

/** The villages picker; one per screen, kept in step with each other. */
const villagesField = (id: string): string =>
  `<label class="villages-field">Villages<select id="${id}" name="villages" data-villages>${VILLAGE_COUNTS.map((c) =>
    `<option value="${c}">${c === 0 ? 'Off' : c}</option>`).join('')}</select></label>`;

/** The fog picker; each screen defaults it to its own map. */
const fogField = (id: string): string =>
  `<label class="fog-field">Visibility<select id="${id}" name="fog" data-fog>${FOG_CHOICES.map((c) => `<option value="${c.value}">${c.label}</option>`).join('')}</select></label>`;

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export function showMainMenu(options: MainMenuOptions): void {
  const root = document.createElement('main');
  root.className = 'table-menu';
  const entry = (id: keyof typeof ENTRY_TEXT): string =>
    `<button type="button" class="menu-entry" data-entry="${id}"><span class="menu-entry-name">${ENTRY_TEXT[id]}</span></button>`;
  root.innerHTML = `
    <nav class="menu-column" aria-label="Main menu">
      <header class="menu-title"><h1>Dots</h1></header>
      <section class="menu-screen" data-screen="home">
        ${entry('quick')}${entry('campaign')}${entry('solo')}${entry('online')}
        <div class="menu-minor">
          <button type="button" class="menu-entry minor" data-entry="guide" aria-expanded="false">How to play</button>
          <button type="button" class="menu-entry minor" data-entry="settings" aria-expanded="false">Settings</button>
        </div>
        <div class="menu-panel" data-panel="guide" hidden>${options.guideHtml}</div>
        <div class="menu-panel" data-panel="settings" hidden>
          <label class="menu-toggle"><input type="checkbox" name="sound"> Sound</label>
          <label class="menu-toggle"><input type="checkbox" name="music"> Music</label>
          <label class="menu-toggle"><input type="checkbox" name="shake"> Screen shake</label>
        </div>
      </section>
      <section class="menu-screen" data-screen="solo" hidden aria-label="Play vs AI">
        <button type="button" class="menu-back">Back</button>
        <h2>Play vs AI</h2>
        <div class="mode-list" id="mode-choice" role="radiogroup" aria-label="Mode"></div>
        <div class="menu-fields">
          <label class="difficulty-field">Difficulty<select id="difficulty-choice" name="difficulty">
            <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
          </select></label>
          <label class="map-field">Map<select id="map-choice" name="map-id"></select></label>
          ${randomFields}
          ${fogField('fog-choice')}
          ${villagesField('villages-choice')}
          ${reinforcementsField('reinforcements-choice')}
          <p class="setup-error" role="alert"></p>
          <button type="button" class="launch">Start match</button>
        </div>
      </section>
      <section class="menu-screen" data-screen="online" hidden aria-label="Multiplayer">
        <button type="button" class="menu-back">Back</button>
        <h2>Multiplayer</h2>
        ${options.online ? `<p class="menu-copy">Make a room and send the code or link to a friend, or join theirs.</p>
          <div class="menu-fields">
            <label class="difficulty-field">Mode<select id="room-mode" name="room-mode">
              ${SOLO_MODES.map(id => `<option value="${id}">${escape(options.modes[id])}</option>`).join('')}
            </select></label>
            <label class="map-field">Map<select id="room-map" name="room-map"><option value="${RANDOM_MAP_ID}" selected>Random map</option><option value="fixed">Fixed maps</option></select></label>
            ${randomFields}
            ${fogField('room-fog')}
            ${villagesField('room-villages')}
            ${reinforcementsField('room-reinforcements')}
          </div>
          <button type="button" class="launch online">Create room</button>
          <form class="join-room"><label for="room-code">Room code</label><div>
            <input id="room-code" name="room" required pattern="[A-Za-z0-9]{4}" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="ABCD">
            <button type="submit">Join room</button>
          </div></form>` : '<p class="menu-copy online-unavailable">To play online, open dots.noriagentic.com.</p>'}
      </section>
      <div class="menu-links">
        <a href="${SOURCE_REPO_URL}" target="_blank" rel="noopener" data-cta="github" aria-label="Source on GitHub"><img src="${githubLogo}" alt=""></a>
        <a href="https://noriagentic.com" target="_blank" rel="noopener" data-cta="nori_agentic" aria-label="Nori Agentic"><img src="${noriLogo}" alt=""></a>
        <a href="https://jiro.bot" target="_blank" rel="noopener" data-cta="jiro" aria-label="Jiro"><img src="${jiroLogo}" alt=""></a>
      </div>
    </nav>`;
  root.querySelector('[data-entry="campaign"] .menu-entry-name')!
    .insertAdjacentHTML('beforeend', ' <span class="campaign-beta">beta</span>');
  // A carried-over table moves into the new menu before the old screen goes, so no frame is drawn without it.
  if (options.stage) root.prepend(options.stage.element);
  document.getElementById('match-setup')?.remove();
  root.id = 'match-setup';
  document.body.append(root);

  const column = root.querySelector<HTMLElement>('.menu-column')!;
  const stage = options.stage ?? new TableStage(root, {
    frontX: options.frontX,
    initial: HOME_SHOT,
    inset: columnInset(column),
    onReady: () => options.onTableReady?.(),
  });
  if (options.stage) {
    stage.setInset(columnInset(column));
    options.onTableReady?.();
  }
  root.dataset.menuScreen = 'home';
  let nav: NavState = INITIAL_NAV;
  let leaving = false;
  let mode = options.mode;
  let roomMode: SoloModeId = 'linear-cp';
  let seed = options.seed;
  let size = options.mapSize;
  const roomMap = root.querySelector<HTMLSelectElement>('#room-map');
  const roomFog = root.querySelector<HTMLSelectElement>('#room-fog');
  /** A random map shows on the table only when it will be played known. */
  const mapOf = (m: SoloModeId, id: string, fog = soloFogValue()): MapData => {
    if (id !== RANDOM_MAP_ID) return options.mapData(m, id);
    const map = options.randomMap(m, seed, size);
    return fog === 'known' ? map : unscoutedSheet(map);
  };
  const soloFogValue = (): string => root.querySelector<HTMLSelectElement>('#fog-choice')?.value ?? 'hidden';

  const links = column.querySelector<HTMLElement>('.menu-links')!;
  for (const cta of ['github', 'nori_agentic', 'jiro'] as const) {
    links.querySelector(`[data-cta="${cta}"]`)?.addEventListener('click', () => options.onLink(cta));
  }
  const screens = new Map([...root.querySelectorAll<HTMLElement>('.menu-screen')].map((s) => [s.dataset.screen!, s]));
  const entries = new Map([...root.querySelectorAll<HTMLButtonElement>('[data-entry]')].map((b) => [b.dataset.entry as HomeEntry, b]));

  const previews = createPreviews(stage, options.modes,
    (m) => {
      const online = nav.screen === 'online' && roomMap !== null && roomFog !== null;
      const id = online
        ? roomMap.value === RANDOM_MAP_ID ? RANDOM_MAP_ID : options.maps(m).find(map => map.id !== RANDOM_MAP_ID)!.id
        : options.mapFor(m);
      const fog = online ? roomFog.value : soloFogValue();
      return { id: id === RANDOM_MAP_ID ? `${id}-${seed}-${size}-${fog}` : id, map: mapOf(m, id, fog) };
    }, [mode, roomMode]);
  function shotFor(screen: NavState['screen']): Shot {
    return screen === 'solo' ? previewShot(mode) : screen === 'online' ? previewShot(roomMode) : HOME_SHOT;
  }

  function render(): void {
    root.dataset.menuScreen = nav.screen;
    links.hidden = nav.screen !== 'home' || nav.panel !== null;
    if (nav.screen === 'home') {
      previews.show(null);
      stage.setDots(homeDots, true);
    } else {
      const active = nav.screen === 'solo' ? mode : roomMode;
      previews.mapChanged(active);
      previews.show(active);
    }
    for (const [id, section] of screens) section.hidden = id !== nav.screen;
    for (const panel of root.querySelectorAll<HTMLElement>('.menu-panel')) panel.hidden = panel.dataset.panel !== nav.panel;
    for (const id of ['guide', 'settings'] as const) entries.get(id)!.setAttribute('aria-expanded', String(nav.panel === id));
  }

  function dispose(keepStage = false): void {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    previews.dispose();
    if (keepStage) stage.setDots(null);
    else stage.dispose();
    // A kept table is adopted by the next screen, which replaces this root; removing it here would detach the table first.
    if (!keepStage) root.remove();
  }

  /** Leave the menu: move the camera, fade the column, then hand over. */
  function leave(shot: Shot, ms: number, then: () => void, keepStage = false, via?: Shot, handoverMs = ms): void {
    if (leaving) return;
    leaving = true;
    root.classList.add('leaving');
    stage.frame(shot, ms, via);
    setTimeout(() => { dispose(keepStage); then(); }, stage.reducedMotion ? 120 : handoverMs);
  }

  function apply(effect: NavEffect): void {
    if (effect.kind === 'quick') {
      leaving = true;
      options.sound('sting');
      dispose();
      options.onQuickStart();
      return;
    }
    render();
    if (effect.kind === 'campaign') {
      options.sound('paper');
      const move = options.campaignMove?.() ?? { to: FULL_SHOT, ms: 1200, handoverMs: 1200 };
      if (move.inset !== undefined) stage.setInset(move.inset, move.ms);
      leave(move.to, move.ms, () => options.onCampaign(stage), true, move.via, move.handoverMs);
    } else if (effect.kind === 'screen') {
      options.sound('paper');
      stage.frame(shotFor(effect.screen), MOVE_MS);
      const focusTarget = effect.screen === 'home' ? entries.get(nav.focus) : screens.get(effect.screen)?.querySelector<HTMLElement>('input:checked, .launch');
      focusTarget?.focus({ preventScroll: true });
    }
  }

  function dispatch(action: Parameters<typeof navigate>[1]): void {
    if (leaving) return;
    const next = navigate(nav, action);
    if (nav.panel !== 'guide' && next.state.panel === 'guide') options.onGuideOpened();
    nav = next.state;
    apply(next.effect);
  }

  for (const [id, button] of entries) {
    button.addEventListener('click', () => { options.sound('tap'); dispatch({ kind: 'select', entry: id }); });
    button.addEventListener('focus', () => { if (nav.screen === 'home') nav = { ...nav, focus: id }; });
    button.addEventListener('pointerenter', () => options.sound('tap'));
  }
  for (const back of root.querySelectorAll<HTMLButtonElement>('.menu-back')) back.addEventListener('click', () => dispatch({ kind: 'back' }));

  function onKey(event: KeyboardEvent): void {
    const typing = event.target instanceof HTMLInputElement && event.target.type === 'text';
    const field = event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement;
    if (event.key === 'Escape' || (nav.screen === 'home' && !field && ['ArrowUp', 'ArrowDown'].includes(event.key))) {
      if (typing && event.key !== 'Escape') return;
      event.preventDefault();
      dispatch({ kind: 'key', key: event.key });
      if (nav.screen === 'home' && event.key !== 'Escape') entries.get(nav.focus)?.focus({ preventScroll: true });
    }
  }
  window.addEventListener('keydown', onKey);
  const onResize = (): void => { if (!leaving) stage.setInset(columnInset(column)); };
  window.addEventListener('resize', onResize);

  // Settings.
  let fx = options.fx;
  const sound = root.querySelector<HTMLInputElement>('[name="sound"]')!;
  const music = root.querySelector<HTMLInputElement>('[name="music"]')!;
  const shake = root.querySelector<HTMLInputElement>('[name="shake"]')!;
  sound.checked = !fx.muted;
  music.checked = fx.music;
  shake.checked = fx.shake;
  sound.onchange = () => { fx = { ...fx, muted: !sound.checked }; options.onFx(fx); };
  music.onchange = () => { fx = { ...fx, music: music.checked }; options.onFx(fx); };
  shake.onchange = () => { fx = { ...fx, shake: shake.checked }; options.onFx(fx); };

  // Play vs AI.
  const modeList = root.querySelector<HTMLElement>('#mode-choice')!;
  modeList.innerHTML = SOLO_MODES.map((id) =>
    `<label class="mode-option"><input type="radio" name="mode" value="${id}"><span>${escape(options.modes[id])}</span></label>`).join('');
  const difficulty = root.querySelector<HTMLSelectElement>('#difficulty-choice')!;
  const mapChoice = root.querySelector<HTMLSelectElement>('#map-choice')!;
  const launch = root.querySelector<HTMLButtonElement>('[data-screen="solo"] .launch')!;
  difficulty.value = options.difficulty;
  difficulty.onchange = () => options.onDifficulty(difficulty.value as Difficulty);

  // Reinforcements: one setting, shown on both screens.
  let reinforcements = options.reinforcements;
  const reinforcementPickers = [...root.querySelectorAll<HTMLSelectElement>('[data-reinforcements]')];
  for (const picker of reinforcementPickers) {
    picker.value = String(reinforcements);
    picker.onchange = () => {
      reinforcements = picker.value === 'unlimited' ? 'unlimited' : Number(picker.value) as ReinforcementChoice;
      for (const other of reinforcementPickers) other.value = picker.value;
      options.onReinforcements(reinforcements);
    };
  }

  // Villages: one setting, shown on both screens.
  let villages = options.villages;
  const villagePickers = [...root.querySelectorAll<HTMLSelectElement>('[data-villages]')];
  for (const picker of villagePickers) {
    picker.value = String(villages);
    picker.onchange = () => {
      villages = parseVillageCount(picker.value) ?? villages;
      for (const other of villagePickers) other.value = picker.value;
      options.sound('paper');
      options.onVillages(villages);
    };
  }

  // The random map's seed: one value, shown on both screens; a new seed redraws the table.
  const sizes = root.querySelectorAll<HTMLSelectElement>('[data-size]');
  for (const picker of sizes) {
    picker.value = size;
    picker.onchange = () => {
      size = parseMapSize(picker.value);
      for (const other of sizes) other.value = size;
      options.sound('paper');
      options.onMapSize(size);
      previews.mapChanged(nav.screen === 'online' ? roomMode : mode);
    };
  }
  const seedInputs = [...root.querySelectorAll<HTMLInputElement>('[data-seed]')];
  const setSeed = (next: number, typed: boolean): void => {
    seed = next;
    for (const input of seedInputs) { input.value = String(seed); input.removeAttribute('aria-invalid'); }
    options.onSeed(seed, typed);
    if (nav.screen === 'online') previews.mapChanged(roomMode);
    else if (mapChoice.value === RANDOM_MAP_ID) previews.mapChanged(mode);
  };
  for (const input of seedInputs) {
    input.value = String(seed);
    input.onchange = () => {
      const typed = parseSeedInput(input.value);
      if (typed === null) input.setAttribute('aria-invalid', 'true');
      else setSeed(typed, true);
    };
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-reroll]')) {
    button.onclick = () => { options.sound('paper'); setSeed(rollSeed(), false); };
  }
  const soloFog = root.querySelector<HTMLSelectElement>('#fog-choice')!;
  soloFog.onchange = () => { options.sound('paper'); if (mapChoice.value === RANDOM_MAP_ID) previews.mapChanged(mode); };
  const soloSeedRow = root.querySelector<HTMLElement>('[data-screen="solo"] .seed-row')!;
  /** Show the seed for a random map, and give each newly picked kind of map its own default fog. */
  const showMapKind = (id: string, row: HTMLElement, fog: HTMLSelectElement): void => {
    const kind = id === RANDOM_MAP_ID ? 'random' : 'fixed';
    row.hidden = kind !== 'random';
    row.parentElement!.querySelector<HTMLElement>('.size-field')!.hidden = row.hidden;
    if (fog.dataset.kind !== kind) { fog.value = defaultFogFor(id); fog.dataset.kind = kind; }
  };

  // Checking a map builds its whole match, so each answer is kept for when the player comes back to it.
  const problems = new Map<string, string | null>();
  const problem = (m: SoloModeId, mapId: string): string | null => {
    const key = `${m}|${mapId}|${difficulty.value}`;
    if (!problems.has(key)) problems.set(key, options.problem(m, mapId));
    return problems.get(key)!;
  };

  function refreshSolo(): void {
    for (const input of modeList.querySelectorAll<HTMLInputElement>('input')) input.checked = input.value === mode;
    const maps = options.maps(mode);
    if (mapChoice.dataset.mode !== mode) {
      mapChoice.innerHTML = maps.map((m) => `<option value="${escape(m.id)}">${escape(m.name)}</option>`).join('');
      mapChoice.dataset.mode = mode;
    }
    mapChoice.value = options.mapFor(mode);
    showMapKind(mapChoice.value, soloSeedRow, soloFog);
    const issue = problem(mode, mapChoice.value);
    root.querySelector('.setup-error')!.textContent = issue ?? '';
    launch.disabled = issue !== null;
  }
  modeList.addEventListener('change', (event) => {
    mode = (event.target as HTMLInputElement).value as SoloModeId;
    options.onMode(mode);
    options.sound('paper');
    refreshSolo();
    const move = previewMove(stage.current(), mode);
    previews.mapChanged(mode);
    previews.show(mode);
    stage.frame(move.to, move.via ? FLY_MS : PAN_MS, move.via);
  });
  mapChoice.onchange = () => {
    options.onMap(mode, mapChoice.value);
    options.sound('paper');
    refreshSolo();
    previews.mapChanged(mode);
  };
  launch.onclick = () => {
    if (leaving) return;
    leaving = true;
    const mapId = mapChoice.value;
    options.sound('sting');
    root.classList.add('leaving', 'starting');
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    // The camera lands on this map's plan where the game will draw it, and the match starts under the table.
    // The heavy part (the match's setup, the sharp plan and its texture) waits 150 ms, while the column's fade
    // starts: done in the click, on SwiftShader it dropped the column and the dots out of one frame.
    requestAnimationFrame(() => setTimeout(() => {
      const map = mapOf(mode, mapId);
      const layout = previews.land(mode, landingPx(previews.layout(mode).plan, map.bounds, 'skirmish'));
      options.onStartSolo(mode, mapId, { stage, plan: layout.plan, kind: 'skirmish', leave: () => root.remove() }, { seed, size, fog: soloFog.value as MatchFog, villages });
    }, 150));
  };
  refreshSolo();

  // Multiplayer.
  if (roomMap && roomFog) {
    const roomChoice = root.querySelector<HTMLSelectElement>('#room-mode')!;
    roomChoice.onchange = () => {
      roomMode = roomChoice.value as SoloModeId;
      options.sound('paper');
      const move = previewMove(stage.current(), roomMode);
      previews.mapChanged(roomMode);
      previews.show(roomMode);
      stage.frame(move.to, move.via ? FLY_MS : PAN_MS, move.via);
    };
    roomFog.onchange = () => { options.sound('paper'); previews.mapChanged(roomMode); };
    const roomSeedRow = root.querySelector<HTMLElement>('[data-screen="online"] .seed-row')!;
    roomMap.onchange = () => {
      options.sound('paper');
      showMapKind(roomMap.value, roomSeedRow, roomFog);
      previews.mapChanged(roomMode);
    };
    showMapKind(roomMap.value, roomSeedRow, roomFog);
    root.querySelector<HTMLButtonElement>('.online')!.onclick = () => leave(previewShot(roomMode), 300, () => options.onCreateRoom(reinforcements, {
      modeId: roomMode,
      ...(roomMap.value === RANDOM_MAP_ID ? { map: { seed, size } } : {}),
      fog: roomFog.value as MatchFog,
      villages,
    }));
    root.querySelector<HTMLFormElement>('.join-room')!.onsubmit = (event) => {
      event.preventDefault();
      const code = root.querySelector<HTMLInputElement>('[name="room"]')!.value.trim().toUpperCase();
      leave(previewShot(roomMode), 300, () => options.onJoinRoom(code));
    };
  }

  render();
  requestAnimationFrame(() => stage.setInset(columnInset(column)));
  entries.get(nav.focus)!.focus({ preventScroll: true });
  performance.mark('dots:menu-ready');
}
