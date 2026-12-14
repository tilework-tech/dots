/**
 * The campaign map, played on the table: the same painted sheet the menu and the intro
 * show (`table/stage.ts`), so arriving here is a camera move over that sheet, never a new
 * screen. The campaign's dressing (each act's watercolour wash and the route in ink, from
 * `overworld-style.ts`) is laid on the paper as a table overlay; the mission seals are
 * buttons that follow their places on the paper every frame through `stage.project`, so
 * they stay on the same terrain while the camera moves. Missions are wax seals once won,
 * an ink ring for the one to play, faint pencil while locked. The column on the left
 * holds the header and the briefing, pinned like a note.
 *
 * Arrivals: a handed-over stage is already moving here (the menu's flight, the intro's
 * pull-back; the column's inset eases in over the rest of that move), and no stage builds
 * a fresh one already framed on the map (links, the result screen). Leaving to the menu or
 * the intro starts the camera move at the click and hands the stage on once the column has
 * faded; starting a mission closes in on its seal first.
 */

import type { Difficulty } from '../ai/index';
import { OVERWORLD, OVERWORLD_HEIGHT, OVERWORLD_WIDTH, currentMission, frontLineX, missionState } from '../campaign/overworld';
import type { CampaignProgress, MissionState } from '../campaign/overworld';
import { NODE_RADIUS } from '../campaign/overworld-map';
import { paintCampaignDressing } from './table/campaign-dressing';
import { CAMPAIGN_RETURN_MS, CAMPAIGN_SHOT, missionShot } from '../menu/campaign-map';
import { FULL_SHOT, HOME_SHOT, SHEET, mapToSheet } from '../menu/shots';
import type { Shot } from '../menu/shots';
import { TableStage, columnInset } from './table/stage';
import type { TableOverlay } from './table/view';
import type { Chart } from './table/chart';
import type { MatchLanding } from './table/reveal';
import './table/fonts.css';
import './table/menu.css';
import './campaign.css';
import { briefingCastHtml } from './briefing-cast';
import { STAR_RULE } from '../render/hud';
import './briefing-cast.css';

export interface CampaignScreenOptions {
  progress: CampaignProgress;
  missions: readonly { id: string; name: string; briefing: string }[];
  difficulty: Difficulty;
  onDifficulty: (difficulty: Difficulty) => void;
  /** Start mission `id`; the table flies to its chart and is handed over in `landing`. */
  onStart: (id: string, landing?: MatchLanding) => void;
  /** Mission `id`'s chart, laid on the table beside the war map for Start to fly to. */
  chart?: (id: string) => Chart | null;
  /** Back to the menu, handing on the table (already moving back to the menu's framing). */
  onBack: (stage: TableStage) => void;
  /** Replay the campaign intro on this table; the screen shows a Prologue button when given. */
  onPrologue?: (stage: TableStage) => void;
  /** The mission to brief first (the result screen's Next sends its mission here); else the one to play next. */
  selected?: string;
  /** The live table, handed over while it is still moving to the campaign framing (`CAMPAIGN_SHOT`). */
  stage?: TableStage;
}

const ACT_NAMES: Record<(typeof OVERWORLD)[number]['act'], string> = { 1: 'Falling back', 2: 'Holding at the water', 3: 'Taking it back' };
/**
 * While testing: every mission can be briefed and started, locked or not. The overworld
 * still shows each node's real state, and a win on any mission is saved.
 */
const ALL_MISSIONS_OPEN = true;
const STATE_WORDS: Record<MissionState, string> = { completed: 'won', available: 'next', locked: 'locked' };
/** Half the smallest touch target (44 CSS px) that `campaign.css` gives each seal on a coarse pointer. */
const TOUCH_REACH_PX = 22;
/** How long the column takes to fade before the table is handed on (ms). */
const HANDOVER_MS = 300;
/** Dressing pixels per map unit: at least the screen's own density at the campaign framing (about 1.7 device px per unit on a phone). */
const DRESSING_SCALE = 1.5;

/** The last dressing painted, by the progress it shows. */
let dressingCache: { key: string; canvas: HTMLCanvasElement } | null = null;
const dressingKey = (progress: CampaignProgress): string => JSON.stringify(progress);

/**
 * The campaign's washes and route for `progress`, painted once and kept. The menu calls this
 * in idle time, so opening the campaign never waits for it (painting costs about 30 ms at 4x CPU).
 */
export function campaignDressing(progress: CampaignProgress): HTMLCanvasElement {
  const key = dressingKey(progress);
  if (dressingCache?.key !== key) dressingCache = { key, canvas: paintCampaignDressing(progress, DRESSING_SCALE) };
  return dressingCache.canvas;
}

/**
 * The campaign framing for this screen: `CAMPAIGN_SHOT`, or on narrow portrait screens
 * (where the column is a sheet across the bottom half) the same shot moved so the map sits
 * in the top half.
 */
function mapShot(): Shot {
  if (window.innerWidth > 700 || window.innerWidth > window.innerHeight) return CAMPAIGN_SHOT;
  const s = window.innerWidth / CAMPAIGN_SHOT.width;
  return { ...CAMPAIGN_SHOT, y: CAMPAIGN_SHOT.y + (window.innerHeight * 0.24) / s };
}

/** Draw the campaign map in place of whatever screen is showing. */
export function showCampaign(options: CampaignScreenOptions): void {
  const { progress, missions } = options;
  const panel = document.createElement('main');
  // `campaign-screen` keeps the page's campaign hooks: no rotate prompt in portrait, no setup-form layout rules.
  panel.className = 'table-menu campaign-table campaign-screen';
  const won = OVERWORLD.filter((node) => missionState(progress, node.id) === 'completed').length;
  panel.innerHTML = `
    <nav class="menu-column campaign-column" aria-label="Campaign">
      <header class="campaign-header">
        <button class="menu-back campaign-back" type="button">Menu</button>
        ${options.onPrologue ? '<button class="menu-back campaign-prologue" type="button">Prologue</button>' : ''}
      </header>
      <h1 class="campaign-title">Campaign <span class="campaign-beta">beta</span></h1>
      <p class="campaign-progress">${won} of ${OVERWORLD.length} missions complete</p>
      <section class="campaign-briefing" aria-label="Briefing">
        <p class="briefing-act"></p>
        <h2></h2>
        <p class="briefing-text" aria-live="polite"></p>
        <p class="briefing-stars">${STAR_RULE}</p>
        <label for="campaign-difficulty">Difficulty</label>
        <select id="campaign-difficulty" name="difficulty">
          <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
        </select>
        <button class="launch campaign-start" type="button">Start mission</button>
      </section>
    </nav>
    <div class="campaign-seals" role="group" aria-label="Missions"></div>`;
  // The table moves into this screen before the old one goes, so no frame is drawn without it.
  const column = panel.querySelector<HTMLElement>('.campaign-column')!;
  const stage = options.stage ?? null;
  if (stage) panel.prepend(stage.element);
  document.getElementById('match-setup')?.remove();
  panel.id = 'match-setup';
  document.body.append(panel);
  const table = stage ?? new TableStage(panel, { frontX: frontLineX(progress), initial: mapShot(), inset: columnInset(column) });
  // From the menu the column is the same width (nothing to ease); from the intro (no column) it eases in with the pull-back.
  table.setInset(columnInset(column), stage ? CAMPAIGN_RETURN_MS - HANDOVER_MS : 0);
  // Narrow portrait screens put the column under the map, so the map is framed higher up.
  if (mapShot() !== CAMPAIGN_SHOT) table.frame(mapShot(), stage ? CAMPAIGN_RETURN_MS - HANDOVER_MS : 0);
  if (stage) {
    panel.classList.add('arriving');
    // Once every seal is pressed down, hover and focus styles take over their transforms again.
    setTimeout(() => panel.classList.remove('arriving'), 2600);
  }

  // The dressing inks in on the paper as the camera arrives.
  let dressing: TableOverlay | null = null;
  let left = false;
  dressing = table.addOverlay(campaignDressing(progress), { x: SHEET.mapX, y: SHEET.mapY, width: OVERWORLD_WIDTH, height: OVERWORLD_HEIGHT });
  dressing.fade(1, table.reducedMotion ? 0 : 900);

  const seals = panel.querySelector<HTMLElement>('.campaign-seals')!;
  const start = panel.querySelector<HTMLButtonElement>('.campaign-start')!;
  const difficulty = panel.querySelector<HTMLSelectElement>('#campaign-difficulty')!;
  difficulty.value = options.difficulty;
  difficulty.onchange = () => options.onDifficulty(difficulty.value as Difficulty);

  let selected = options.selected !== undefined && OVERWORLD.some((n) => n.id === options.selected) ? options.selected : currentMission(progress);
  const nodes = OVERWORLD.map((node, index) => {
    const state = missionState(progress, node.id);
    const name = missions.find((m) => m.id === node.id)?.name ?? node.place;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mission-node';
    button.dataset.state = state;
    button.textContent = String(index + 1);
    button.style.setProperty('--stamp-delay', `${index * 45}ms`);
    button.setAttribute('aria-label', `Mission ${index + 1}: ${name}, ${STATE_WORDS[state]}`);
    button.onclick = (event) => select(tappedMission(event) ?? node.id);
    seals.append(button);
    return { node, button, sheet: mapToSheet(node.x, node.y) };
  });

  // Each seal sits on its place on the paper, frame by frame, wherever the camera is.
  let placedKey = '';
  let focusPending = true;
  let raf = 0;
  function place(): void {
    if (left || !panel.isConnected) return;
    const first = table.project(nodes[0]!.sheet.x, nodes[0]!.sheet.y);
    const edge = table.project(nodes[0]!.sheet.x + NODE_RADIUS, nodes[0]!.sheet.y);
    if (first && edge) {
      const key = `${first.x.toFixed(1)},${first.y.toFixed(1)},${edge.x.toFixed(2)},${innerWidth}x${innerHeight}`;
      if (key !== placedKey) {
        placedKey = key;
        const size = 2 * Math.hypot(edge.x - first.x, edge.y - first.y);
        seals.style.setProperty('--seal', `${size.toFixed(1)}px`);
        for (const n of nodes) {
          const p = table.project(n.sheet.x, n.sheet.y)!;
          n.button.style.left = `${p.x.toFixed(1)}px`;
          n.button.style.top = `${p.y.toFixed(1)}px`;
        }
        seals.classList.add('placed');
        // Keyboard focus waits until the seals are on the paper (a fresh table paints its sheet first).
        if (focusPending) {
          focusPending = false;
          nodes.find((n) => n.node.id === selected)?.button.focus({ preventScroll: true });
        }
      }
    }
    raf = requestAnimationFrame(place);
  }
  place();

  /**
   * A pointer tap goes to the mission nearest where it landed: on a phone the seals' touch
   * targets are wider than the seals and overlap, so the button under the finger may be
   * a neighbour's. A keyboard press (no pointer position, `detail` 0) keeps its button.
   */
  function tappedMission(event: MouseEvent): string | undefined {
    if (event.detail === 0) return undefined;
    const reach = Math.max(seals.style.getPropertyValue('--seal') ? parseFloat(seals.style.getPropertyValue('--seal')) / 2 : 0, TOUCH_REACH_PX);
    let best: { id: string; d: number } | undefined;
    for (const n of nodes) {
      const r = n.button.getBoundingClientRect();
      const d = Math.hypot(event.clientX - (r.left + r.width / 2), event.clientY - (r.top + r.height / 2));
      if (d <= reach && (!best || d < best.d)) best = { id: n.node.id, d };
    }
    return best?.id;
  }

  function select(id: string): void {
    selected = id;
    const index = OVERWORLD.findIndex((node) => node.id === id);
    const node = OVERWORLD[index]!;
    const mission = missions.find((m) => m.id === id);
    const locked = !ALL_MISSIONS_OPEN && missionState(progress, id) === 'locked';
    for (const n of nodes) n.button.setAttribute('aria-current', String(n.node.id === id));
    panel.querySelector('.briefing-act')!.textContent = `Act ${node.act} · ${ACT_NAMES[node.act]} · Mission ${index + 1}`;
    panel.querySelector('.campaign-briefing h2')!.textContent = mission?.name ?? node.place;
    panel.querySelector('.briefing-text')!.textContent = locked
      ? 'Win the earlier missions to unlock this one.'
      : mission?.briefing ?? '';
    panel.querySelector('.briefing-cast')?.remove();
    panel.querySelector('.briefing-text')!.insertAdjacentHTML('afterend',
      briefingCastHtml(locked ? '' : mission?.briefing ?? '', import.meta.env.BASE_URL));
    panel.querySelector('.briefing-cast')?.addEventListener('error', (event) => {
      if (event.target instanceof HTMLImageElement) event.target.hidden = true;
    }, true);
    start.disabled = locked;
    if (!locked) prepareChart(id);
  }

  /**
   * The selected mission's chart lies on the table out of view (right of the war map),
   * painted in idle time once a mission is selected, so Start flies to it without waiting.
   */
  let laid: { id: string; chart: Chart; overlay: TableOverlay } | null = null;
  const lay = (id: string, chart: Chart): Chart => {
    laid?.overlay.dispose();
    const overlay = table.addOverlay(chart.canvas, chart.rect);
    overlay.fade(1, 0);
    laid = { id, chart, overlay };
    return chart;
  };
  const chartFor = (id: string): Chart | null => {
    if (laid?.id === id) return laid.chart;
    const chart = options.chart?.(id) ?? null;
    return chart ? lay(id, chart) : null;
  };
  let pending = 0;
  const prepareChart = (id: string): void => {
    if (!options.chart || laid?.id === id) return;
    const ticket = ++pending;
    const paint = (): void => {
      if (left || ticket !== pending || laid?.id === id) return;
      const chart = options.chart!(id);
      if (chart) lay(id, chart);
    };
    if ('requestIdleCallback' in window) requestIdleCallback(paint, { timeout: 3000 });
    else setTimeout(paint, 600);
  };
  /** The chart is for Start only; a screen the table goes back to does not keep it. */
  const dropChart = (): void => { laid?.overlay.dispose(); laid = null; };

  const onResize = (): void => {
    table.setInset(columnInset(column));
    table.frame(mapShot(), 0);
  };
  window.addEventListener('resize', onResize);

  /** Stop this screen: the seals and the column go, the dressing fades off the paper. */
  function leave(): void {
    left = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', onResize);
    panel.classList.add('leaving');
    // A Web Animation, not the CSS transition: the column's arriving animation (fill both) would make a transition snap.
    column.animate([{ opacity: 1 }, { opacity: 0 }], { duration: table.reducedMotion ? 0 : 260, fill: 'forwards' });
    const ink = dressing;
    if (ink) {
      ink.fade(0, table.reducedMotion ? 0 : 500);
      setTimeout(() => ink.dispose(), 520);
    }
  }
  /** Leave with the camera already on its way, and hand the table on once the column has faded. */
  const handOver = (then: (stage: TableStage) => void): void => {
    leave();
    dropChart();
    // The next screen takes the table and replaces this one; removing it first would leave a frame without the table.
    setTimeout(() => then(table), table.reducedMotion ? 0 : HANDOVER_MS);
  };

  start.onclick = () => {
    if (left) return;
    const chart = chartFor(selected);
    leave();
    if (!chart) {
      table.frame(missionShot(selected), 700);
      setTimeout(() => { table.dispose(); panel.remove(); options.onStart(selected); }, table.reducedMotion ? 100 : 700);
      return;
    }
    options.onStart(selected, { stage: table, plan: chart.plan, kind: 'mission', leave: () => panel.remove() });
  };
  panel.querySelector<HTMLButtonElement>('.campaign-back')!.onclick = () => {
    if (left) return;
    table.frame(HOME_SHOT, 1100);
    handOver(options.onBack);
  };
  const prologue = panel.querySelector<HTMLButtonElement>('.campaign-prologue');
  if (prologue && options.onPrologue) {
    prologue.onclick = () => {
      if (left) return;
      table.setInset(0, 900);
      table.frame(FULL_SHOT, 900);
      handOver(options.onPrologue!);
    };
  }

  select(selected);
}
