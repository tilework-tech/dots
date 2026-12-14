/**
 * The campaign intro on the table (timeline in `menu/campaign-intro.ts`): the camera
 * moves over the paper while ink washes spread (the colony, the railway, the Empire),
 * places are circled, portraits are pinned and a caption narrates each beat. It ends
 * close on the Kingswood with the Hunt's own briefing, difficulty and Begin. Skip with
 * the button, Esc, or by holding anywhere. Takes over the menu's live table when there
 * is one, so the move from the menu into the intro is one continuous shot.
 */
import type { Difficulty } from '../../ai/index';
import { INTRO_BEATS, INTRO_DURATION, introAt } from '../../menu/campaign-intro';
import type { Wash } from '../../menu/campaign-intro';
import { FULL_SHOT, SHEET, mapToSheet } from '../../menu/shots';
import { CAMPAIGN_RETURN_MS, CAMPAIGN_SHOT } from '../../menu/campaign-map';
import { MAINLAND, ISLANDS, RAILWAY } from '../../campaign/overworld-map';
import type { Point } from '../../campaign/overworld-map';
import { OVERWORLD_HEIGHT, OVERWORLD_WIDTH } from '../../campaign/overworld';
import portraits from '../../../public/art/portraits/manifest.json';
import { assetUrl } from '../deploy';
import { briefingCastHtml } from '../briefing-cast';
import type { SoundKind } from '../sound-cues';
import { TableStage } from './stage';
import type { TableDot, TableOverlay } from './view';
import { seeded } from './rand';
import './menu.css';
import './intro.css';
import '../briefing-cast.css';
import type { Chart } from './chart';
import type { MatchLanding } from './reveal';

export interface IntroOptions {
  /** The menu's table, carried over; a fresh one is made when absent (Prologue from the campaign map). */
  stage?: TableStage;
  frontX: number;
  hunt: { name: string; briefing: string };
  difficulty: Difficulty;
  sound: (kind: SoundKind) => void;
  /** The intro reached its end or was skipped. */
  onSeen: () => void;
  /** Begin the Hunt; the table flies to its chart and is handed over in `landing`. */
  onBegin: (difficulty: Difficulty, landing?: MatchLanding) => void;
  /** The Hunt's chart, laid on the table beside the war map for Begin to fly to. */
  chart?: () => Chart | null;
  /** Open the campaign map, handing on the table, already pulling back to the map's framing. */
  onMap: (stage: TableStage) => void;
}

/** How long a skip takes to spread the rest of the washes and ink (ms). */
const SKIP_SPREAD_MS = 700;
/** Hold this long anywhere to skip (ms). */
const HOLD_MS = 800;
/** Ink overlay pixels per map unit: about the sheet texture's own density at the closest shot. */
const INK_SCALE = 2;
/** Wash overlay pixels per map unit: washes are soft, so a quarter-size canvas is enough and cheap to update. */
const WASH_SCALE = 0.5;
/** Places circled in ink, per beat: [beat, map x, map y]. */
const CIRCLES: readonly (readonly [number, number, number])[] = [
  [1, 122, 330], [1, 196, 392], [2, 268, 250], [5, 760, 338], [5, 868, 446],
];

/** Adds a closed ring to the current path (call `beginPath` first). */
const ringPath = (ctx: CanvasRenderingContext2D, points: readonly Point[]): void => {
  ctx.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i]![0], points[i]![1]);
  ctx.closePath();
};

/** A watercolour wash, fully spread: colony (blue, west of the front) or Empire (red, east of it). Painted once. */
function paintWash(ctx: CanvasRenderingContext2D, wash: Exclude<Wash, 'rail'>, frontX: number): void {
  const p = 1;
  ctx.save();
  ctx.beginPath();
  ringPath(ctx, MAINLAND);
  for (const island of ISLANDS) ringPath(ctx, island);
  ctx.clip('nonzero');
  const colony = wash === 'colony';
  const reach = colony ? 60 + p * (frontX - 40) : OVERWORLD_WIDTH - p * (OVERWORLD_WIDTH - frontX + 20);
  const edge = 46;
  const g = colony
    ? ctx.createLinearGradient(reach - edge, 0, reach, 0)
    : ctx.createLinearGradient(reach, 0, reach + edge, 0);
  const colour = colony ? '59,110,200' : '179,52,42';
  const alpha = colony ? 0.16 : 0.3;
  if (colony) {
    g.addColorStop(0, `rgba(${colour},${alpha})`);
    g.addColorStop(1, `rgba(${colour},0)`);
  } else {
    g.addColorStop(0, `rgba(${colour},0)`);
    g.addColorStop(1, `rgba(${colour},${alpha})`);
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  // Pigment pooled along the wash's spreading edge and in a few blooms.
  const rand = seeded(colony ? 3 : 9);
  for (let i = 0; i < 26; i++) {
    const x = colony ? 60 + rand() * Math.max(0, reach - 80) : reach + 30 + rand() * Math.max(0, OVERWORLD_WIDTH - reach - 30);
    const y = rand() * OVERWORLD_HEIGHT;
    const r = 14 + rand() * 40;
    const bloom = ctx.createRadialGradient(x, y, 0, x, y, r);
    bloom.addColorStop(0, `rgba(${colour},${0.09 + rand() * 0.09})`);
    bloom.addColorStop(1, `rgba(${colour},0)`);
    ctx.fillStyle = bloom;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.restore();
}

/** Show the painted wash `full` spread `p` of the way: copy it and fade it out past the spreading edge. */
function revealWash(ctx: CanvasRenderingContext2D, full: HTMLCanvasElement, wash: Exclude<Wash, 'rail'>, p: number, frontX: number): void {
  ctx.clearRect(0, 0, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  if (p <= 0) return;
  ctx.drawImage(full, 0, 0, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  if (p >= 1) return;
  const colony = wash === 'colony';
  const reach = colony ? 60 + p * (frontX - 40) : OVERWORLD_WIDTH - p * (OVERWORLD_WIDTH - frontX + 20);
  const edge = 60;
  const mask = colony ? ctx.createLinearGradient(reach - edge, 0, reach, 0) : ctx.createLinearGradient(reach + edge, 0, reach, 0);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  ctx.restore();
}

/** The railway inked over, and places circled by hand, as far as the timeline has drawn them. */
function paintInk(ctx: CanvasRenderingContext2D, rail: number, circles: readonly number[]): void {
  ctx.clearRect(0, 0, OVERWORLD_WIDTH, OVERWORLD_HEIGHT);
  if (rail > 0) {
    let total = 0;
    for (let i = 1; i < RAILWAY.length; i++) total += Math.hypot(RAILWAY[i]![0] - RAILWAY[i - 1]![0], RAILWAY[i]![1] - RAILWAY[i - 1]![1]);
    let left = total * rail;
    ctx.strokeStyle = 'rgba(20,24,30,.85)';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(RAILWAY[0]![0], RAILWAY[0]![1]);
    for (let i = 1; i < RAILWAY.length && left > 0; i++) {
      const [ax, ay] = RAILWAY[i - 1]!;
      const [bx, by] = RAILWAY[i]!;
      const len = Math.hypot(bx - ax, by - ay);
      const k = Math.min(1, left / len);
      ctx.lineTo(ax + (bx - ax) * k, ay + (by - ay) * k);
      left -= len;
    }
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(140,30,22,.85)';
  ctx.lineWidth = 1.6;
  CIRCLES.forEach(([, x, y], i) => {
    const p = circles[i] ?? 0;
    if (p <= 0) return;
    ctx.beginPath();
    const start = -2.2 + i * 0.7;
    for (let a = 0; a <= p * Math.PI * 2.15; a += 0.12) {
      const r = 21 + Math.sin(a * 3 + i) * 1.4 + a * 0.5;
      const px = x + Math.cos(start + a) * r;
      const py = y + Math.sin(start + a) * r * 0.82;
      if (a === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
  });
}

/** Dots on the march and in the wood, once the intro reaches them. */
function introDots(beat: number, now: number): TableDot[] {
  const t = now / 1000;
  const dots: TableDot[] = [];
  if (beat >= 5) {
    for (let i = 0; i < 6; i++) {
      const p = mapToSheet(752 + (i % 3) * 6, 330 + Math.floor(i / 3) * 6);
      dots.push({ x: p.x + Math.sin(t + i) * 0.5, y: p.y, side: 'a', r: 2.6 });
    }
    for (let i = 0; i < 4; i++) {
      const p = mapToSheet(846 + i * 5 + Math.sin(t * 0.8 + i) * 2, 432 + (i % 2) * 5);
      dots.push({ ...p, side: 'a', r: 2.4 });
    }
  }
  if (beat >= 6) {
    for (let i = 0; i < 5; i++) {
      const a = t * 0.35 + i * 1.3;
      const p = mapToSheet(886 + Math.cos(a) * 9 + i * 2, 468 + Math.sin(a * 1.3) * 6);
      dots.push({ ...p, side: 'b', r: 2.4 });
    }
  }
  return dots;
}

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;');

export function showCampaignIntro(options: IntroOptions): void {
  const root = document.createElement('main');
  root.className = 'table-menu campaign-intro intro-opening';
  const stage = options.stage ?? new TableStage(root, { frontX: options.frontX, initial: FULL_SHOT, inset: 0 });
  root.insertAdjacentHTML('beforeend', `
    <div class="intro-portraits" aria-hidden="true"></div>
    <p class="intro-caption" role="status" aria-live="polite"></p>
    <div class="intro-controls">
      <button type="button" class="intro-skip">Skip intro</button>
    </div>
    <div class="intro-hold" aria-hidden="true"><svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="16"/></svg></div>
    <section class="intro-briefing" hidden aria-label="${escape(options.hunt.name)}">
      <p class="briefing-act">Act 1 · Falling back · Mission 1</p>
      <h2>${escape(options.hunt.name)}</h2>
      <p class="briefing-text">${escape(options.hunt.briefing)}</p>
      ${briefingCastHtml(options.hunt.briefing, import.meta.env.BASE_URL)}
      <label>Difficulty<select name="intro-difficulty">
        <option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option>
      </select></label>
      <button type="button" class="launch intro-begin">Start the Hunt</button>
      <button type="button" class="menu-back intro-map">Campaign map</button>
    </section>`);
  // A carried-over table moves in before the old screen goes, so no frame is drawn without it.
  if (options.stage) root.prepend(stage.element);
  document.getElementById('match-setup')?.remove();
  root.id = 'match-setup';
  document.body.append(root);
  // The letterbox bars slide in over the table once the root has been drawn without them.
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('intro-opening')));
  // A carried-over table is already on its way to the full sheet (the caller started the move at its click).
  if (!options.stage) stage.frame(FULL_SHOT, 0);
  stage.setInset(0, 900);

  const caption = root.querySelector<HTMLElement>('.intro-caption')!;
  const portraitBox = root.querySelector<HTMLElement>('.intro-portraits')!;
  const briefing = root.querySelector<HTMLElement>('.intro-briefing')!;
  const hold = root.querySelector<HTMLElement>('.intro-hold')!;
  const difficulty = root.querySelector<HTMLSelectElement>('[name="intro-difficulty"]')!;
  difficulty.value = options.difficulty;

  // The washes and the ink, each on its own overlay over the map's part of the sheet.
  const mapRect = { x: SHEET.mapX, y: SHEET.mapY, width: OVERWORLD_WIDTH, height: OVERWORLD_HEIGHT };
  const surface = (scale: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(OVERWORLD_WIDTH * scale);
    canvas.height = Math.round(OVERWORLD_HEIGHT * scale);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    return { canvas, ctx };
  };
  const layer = (scale: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; overlay: TableOverlay; last: string } => {
    const { canvas, ctx } = surface(scale);
    const overlay = stage.addOverlay(canvas, mapRect);
    overlay.fade(1, 0);
    return { canvas, ctx, overlay, last: '' };
  };
  const colony = layer(WASH_SCALE);
  const empire = layer(WASH_SCALE);
  const ink = layer(INK_SCALE);
  const fullWash = (wash: Exclude<Wash, 'rail'>): HTMLCanvasElement => {
    const { canvas, ctx } = surface(WASH_SCALE);
    paintWash(ctx, wash, options.frontX);
    return canvas;
  };
  const fullColony = fullWash('colony');
  const fullEmpire = fullWash('empire');

  const start = performance.now();
  let beat = -1;
  let ended = false;
  let raf = 0;
  let lastPaint = 0;

  function paint(t: number, force = false): void {
    const frame = introAt(t);
    const reduced = stage.reducedMotion;
    const washes = reduced ? { colony: frame.washes.colony > 0 ? 1 : 0, rail: frame.washes.rail > 0 ? 1 : 0, empire: frame.washes.empire > 0 ? 1 : 0 } : frame.washes;
    const circles = CIRCLES.map(([b], i) => {
      const startAt = INTRO_BEATS[b]!.at + 0.9 + (i % 2) * 0.5;
      return reduced ? (t >= startAt ? 1 : 0) : Math.min(1, Math.max(0, (t - startAt) / 1.1));
    });
    const keys = [washes.colony.toFixed(2), washes.empire.toFixed(2), `${washes.rail.toFixed(2)}:${circles.map((c) => c.toFixed(2)).join(',')}`];
    const now = performance.now();
    if (!force && now - lastPaint < 60) return;
    lastPaint = now;
    if (keys[0] !== colony.last) { revealWash(colony.ctx, fullColony, 'colony', washes.colony, options.frontX); colony.overlay.refresh(); colony.last = keys[0]!; }
    if (keys[1] !== empire.last) { revealWash(empire.ctx, fullEmpire, 'empire', washes.empire, options.frontX); empire.overlay.refresh(); empire.last = keys[1]!; }
    if (keys[2] !== ink.last) { paintInk(ink.ctx, washes.rail, circles); ink.overlay.refresh(); ink.last = keys[2]!; }
  }

  function showPortraits(ids: readonly string[]): void {
    const current = [...portraitBox.children].map((c) => (c as HTMLElement).dataset.id);
    if (current.join() === ids.join()) return;
    portraitBox.replaceChildren(...ids.map((id) => {
      const p = (portraits as Record<string, { name: string; src: string; src2x: string; enemy: boolean }>)[id]!;
      const figure = document.createElement('figure');
      figure.className = `intro-portrait${p.enemy ? ' enemy' : ''}`;
      figure.dataset.id = id;
      figure.innerHTML = `<img src="${assetUrl(import.meta.env.BASE_URL, p.src)}" srcset="${assetUrl(import.meta.env.BASE_URL, p.src)} 1x, ${assetUrl(import.meta.env.BASE_URL, p.src2x)} 2x" width="256" height="256" alt=""><figcaption>${escape(p.name)}</figcaption>`;
      return figure;
    }));
  }

  function tick(now: number): void {
    if (ended || !root.isConnected) return;
    const t = (now - start) / 1000;
    const frame = introAt(t);
    if (frame.done) { finish(); return; }
    if (frame.beat !== beat) {
      beat = frame.beat;
      if (beat > 0) { stage.frame(INTRO_BEATS[beat]!.shot, 2600); options.sound('paper'); }
      caption.textContent = frame.caption;
      showPortraits(frame.portraits);
      stage.setDots(beat >= 5 ? (n) => introDots(beat, n) : null);
    }
    caption.style.opacity = String(frame.captionOpacity);
    paint(t);
    raf = requestAnimationFrame(tick);
  }

  /** The Hunt's chart, lying on the table out of view right of the war map. */
  let laid: { chart: Chart; overlay: TableOverlay } | null = null;
  function huntChart(): Chart | null {
    if (laid) return laid.chart;
    const chart = options.chart?.() ?? null;
    if (!chart) return null;
    const overlay = stage.addOverlay(chart.canvas, chart.rect);
    overlay.fade(1, 0);
    laid = { chart, overlay };
    return chart;
  }

  function finish(): void {
    if (ended) return;
    ended = true;
    cancelAnimationFrame(raf);
    options.onSeen();
    // A skip spreads the rest of the ink quickly rather than all at once, so the map never jumps.
    const from = Math.min(INTRO_DURATION + 1, (performance.now() - start) / 1000);
    const catchUpStart = performance.now();
    const catchUp = (now: number): void => {
      if (leaving || !root.isConnected) return;
      const k = stage.reducedMotion ? 1 : Math.min(1, (now - catchUpStart) / SKIP_SPREAD_MS);
      paint(from + (INTRO_DURATION + 1 - from) * k, k >= 1);
      if (k < 1) requestAnimationFrame(catchUp);
    };
    catchUp(catchUpStart);
    const last = INTRO_BEATS[INTRO_BEATS.length - 1]!;
    stage.frame({ ...last.shot, width: last.shot.width * 1.25 }, 900);
    stage.setDots((n) => introDots(6, n));
    caption.style.opacity = '0';
    showPortraits([]);
    root.classList.add('intro-ended');
    briefing.hidden = false;
    // Paint the Hunt's chart in idle time while the briefing is read, so Begin flies to it without waiting.
    const prepare = (): void => { if (!leaving) huntChart(); };
    if ('requestIdleCallback' in window) requestIdleCallback(prepare, { timeout: 3000 });
    else setTimeout(prepare, 600);
    root.querySelector<HTMLButtonElement>('.intro-begin')!.focus({ preventScroll: true });
  }

  function dispose(keepStage = false): void {
    ended = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey);
    if (!keepStage) stage.dispose();
    // A kept table is adopted by the campaign map, which replaces this root.
    if (!keepStage) root.remove();
  }

  /**
   * To the campaign map on this same table: the camera pulls back from the Kingswood to the
   * whole map at once, the intro's washes and ink fade off the paper, and the table is
   * handed on once the briefing note has faded.
   */
  /** Set once Begin or the campaign map has been chosen: only one of them may take the table. */
  let leaving = false;
  function openMap(): void {
    if (leaving) return;
    leaving = true;
    laid?.overlay.dispose();
    laid = null;
    ended = true;
    cancelAnimationFrame(raf);
    root.classList.add('leaving');
    // A Web Animation, not a CSS transition: the note's entrance animation (fill both) would make a transition snap.
    briefing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: stage.reducedMotion ? 0 : 260, fill: 'forwards' });
    stage.setDots(null);
    stage.frame(CAMPAIGN_SHOT, CAMPAIGN_RETURN_MS);
    const fade = stage.reducedMotion ? 0 : 600;
    for (const layer of [colony, empire, ink]) layer.overlay.fade(0, fade);
    setTimeout(() => { for (const layer of [colony, empire, ink]) layer.overlay.dispose(); }, fade + 20);
    setTimeout(() => { dispose(true); options.onMap(stage); }, stage.reducedMotion ? 0 : 300);
  }

  // Skip: the button, Esc, or a press held anywhere on the table.
  root.querySelector<HTMLButtonElement>('.intro-skip')!.onclick = () => { options.sound('tap'); finish(); };
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  root.addEventListener('pointerdown', (event) => {
    if (ended || (event.target as HTMLElement).closest('button, select, .intro-briefing')) return;
    hold.classList.add('holding');
    holdTimer = setTimeout(() => { hold.classList.remove('holding'); finish(); }, HOLD_MS);
  });
  const release = (): void => { clearTimeout(holdTimer); hold.classList.remove('holding'); };
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('pointerleave', release);
  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (!ended) finish();
    else openMap();
  }
  window.addEventListener('keydown', onKey);

  root.querySelector<HTMLButtonElement>('.intro-begin')!.onclick = () => {
    if (leaving) return;
    leaving = true;
    options.sound('sting');
    const chosen = difficulty.value as Difficulty;
    root.classList.add('leaving');
    const chart = huntChart();
    if (!chart) {
      const last = INTRO_BEATS[INTRO_BEATS.length - 1]!;
      stage.frame({ ...last.shot, width: last.shot.width * 0.7 }, 700);
      setTimeout(() => { dispose(); options.onBegin(chosen); }, stage.reducedMotion ? 100 : 700);
      return;
    }
    // Off the war map and over the table to the Hunt's own chart, landing where the game will draw it.
    // A Web Animation, not a CSS transition: the note's entrance animation (fill both) would make a transition snap.
    briefing.animate([{ opacity: 1 }, { opacity: 0 }], { duration: stage.reducedMotion ? 0 : 260, fill: 'forwards' });
    stage.setDots(null);
    dispose(true);
    options.onBegin(chosen, { stage, plan: chart.plan, kind: 'mission', leave: () => root.remove() });
  };
  root.querySelector<HTMLButtonElement>('.intro-map')!.onclick = () => openMap();

  options.sound('sting');
  raf = requestAnimationFrame(tick);
}
