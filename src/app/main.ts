/**
 * Composition root and DOM boundary. This is the one file that touches the
 * browser (canvas, pointer events, `requestAnimationFrame`, resize, WebSocket)
 * and the only file that needs the DOM lib — hence its own tsconfig.app.json. It
 * wires the deterministic core to the render, input, net, and AI layers.
 *
 * By default the page opens a **main menu** (`runMenu`) so a player can pick a mode
 * with a tap — no URL params needed; the `?solo` / `?online` params still deep-link
 * straight into a mode. The entry modes share one match loop (`runMatch`):
 *   - **Online 1v1** (`?online`, or a menu tap): open a WebSocket to the rooms server,
 *     wait for the `start` handshake (the shared `MatchDefinition` plus this peer's
 *     team), and run a `NetClient` over the socket against a remote human.
 *   - **Single-player vs AI** (`?solo`, optionally `?solo=<seed>` and
 *     `&difficulty=easy|medium|hard`): build a local match from a seed with no
 *     server and no socket, and run a `SinglePlayerDriver` that drives the human as
 *     team `A` and a local `AiController` as team `B` at the chosen difficulty.
 *   - **Replay** (`?replay`, or `?replay&vs=<tier>`): a dev-only URL entry that
 *     fetches the log sink's file list, draws a tap-driven picker, and plays a
 *     recorded match back through the render loop (faithfully, or against a live AI).
 * In the dev server, every match streams an always-on JSONL log to the log sink
 * (`logs/<runId>.jsonl`, which doubles as the deterministic replay file); the
 * production bundle ships none of that wiring (`import.meta.env.DEV`-guarded).
 * Every driver exposes the same `{queueOrder, runFrame}` surface, so the pointer
 * handling, camera, rendering, and fixed-timestep loop are identical across modes.
 */

import { trackMatch } from './analytics';
import { startAnalytics } from './analytics-dom';
import { AUTHORED_MODES, authoredMap, listAuthoredMaps } from '../core/authored-maps';
import { Simulation, cloneMatchDefinition, listThemes, parseMapData, parseReinforcementChoice, roomReinforcementsText } from '../core/index';
import type { MapData, MatchDefinition, MatchResult, ReinforcementChoice, SideId, Theme, Vec2 } from '../core/index';
import { SPLIT_HINT_KEY, SPLIT_HINT_SECONDS, SPLIT_HINT_TEXT, splitHintDue } from './split-hint';
import { Gesture, ringIds } from '../input/index';
import { areaGrab, companiesInRing, companyOf, hitOwnedUnit, lockedUnitsAt, nearestGroup, unitFollower, unorderableUnits } from '../input/hit-unit';
import { labelPlacement, selectionLabel } from '../input/selection-label';
import { rankNearest } from '../input/nearest-grab';
import { meterLayout } from '../input/nearest-meter';
import type { MeterInput } from '../input/nearest-meter';
import { THUMB_SELECT_KEY, thumbSelect } from './thumb-setting';
import { idleUnitIds } from '../input/idle';
import { grabbable } from '../input/order';
import { activePoint, loupePlacement, thumbSide, LOUPE_RADIUS_PX, LOUPE_ZOOM } from '../input/thumb';
import { dropEcho } from '../input/drop-marker';
import { drawnFraction, markSeed, sketchArrowhead, sketchBox, sketchCross, sketchHatch, sketchRing, sketchStroke } from '../render/pencil';
import { HAND, loadCanvasFonts } from './table/fonts';
import type { MoveOrder } from '../input/index';
import { AiController, DEFAULT_DIFFICULTY, SinglePlayerDriver, parseDifficulty } from '../ai/index';
import type { AttackIntent } from '../ai/index';
import type { Difficulty } from '../ai/index';
import { LockstepSession, NetClient, SocketTransport } from '../net/index';
import { parseRoomSetup } from '../net/index';
import type { RoomSetup, StartMessage, TurnAppliedObserver, WebSocketLike } from '../net/index';
import { parseMapSize } from '../core/procedural/size';
import type { MapSize } from '../core/procedural/size';
import { proceduralMap } from '../core/procedural/generate';
import { RANDOM_MAP_CHOICE, RANDOM_MAP_ID, rollSeed, roomSetupText } from './map-choice';
import { onlinePlayAvailable } from './deploy';
import { LogBuffer, LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import {
  FogField,
  fitCamera,
  hitTestPlayground,
  hudSidesFromStatus,
  hudPoints,
  hudRules,
  hudViewModel,
  lobbyCopy,
  renderCaptureOwners,
  renderFlags,
  renderFog,
  renderFrame,
  renderPath,
  renderRefusal,
  renderLockBadges,
  renderAiIntents,
  renderFlankArcs,
  renderPayloads,
  renderPlayground,
  renderFocusRing,
  renderMapCounters,
  renderRegions,
  renderBombardments,
  renderSightRings,
  renderShieldRings,
  renderRoutes,
  renderSelection,
  screenToWorld,
} from '../render/index';
import type { Camera, Canvas2D, HudSurface, LobbyView } from '../render/index';
import { DEFAULT_MENU_STATE } from '../menu/index';
import type { MenuState, SoloModeId } from '../menu/index';
import { DEFAULT_PLAYGROUND_STATE, applyPlaygroundTap, generatePlaygroundView } from '../playground/index';
import type { PlaygroundState, PlaygroundView } from '../playground/index';
import { getScenario, listScenarios } from '../campaign/catalogue';
import { CAMPAIGN_STORAGE_KEY, OVERWORLD, currentMission, frontLineX, parseCampaignProgress, recordVictory, serializeCampaignProgress } from '../campaign/overworld';
import type { CampaignProgress } from '../campaign/overworld';
import { PLAYER_SIDE, scenarioMatchDefinition } from '../campaign/scenario';
import { createMatchSimulation } from './match';
import { fixedMatchDefinition, musterLandmarks, objectivesForDef, parseVillageCountParam, parseVillageOption, proceduralMatchDefinition, QUICK_START_DIFFICULTY, quickStartMatch, soloMatchDefinition } from './setup';
import type { VillageCount } from '../core/villages';
import { campaignMissionRoutes, scenarioEntry } from './campaign-entry';
import type { ScenarioEntry } from './campaign-entry';
import {
  ReplayDriver,
  matchDefFromHeader,
  hitTestReplayRows,
  parseReplay,
  replayRows,
} from '../replay/index';
import { planSteps, completeSteps, MatchClock } from './loop';
import { RenderScale } from './render-scale';
import { CampaignSpeedController } from './campaign-speed';
import { mountCampaignSpeedControl } from './campaign-speed-dom';
import './campaign-speed.css';
import { onlineHudRules } from '../net/online-hud';
import { onlineEndNotice } from '../net/status';
import type { DisconnectReason } from '../net/socket';
import type { FogImageSurface, FogRect } from '../render/renderer';
import { fogImageRects, renderVillagesAboveFog, unseenMaskPixels } from '../render/renderer';
import { renderVillageFlashes, VillageNews } from '../render/village-news';
import { renderBarrier, renderDelivery } from '../render/assault';
import { COLORS, teamColor } from '../render/colors';
import type { HudMapCounterModel } from '../render/hud';
import { BattleEffects } from '../render/effects';
import { loadFxPrefs, mountFxControls, saveFxPrefs } from './fx-controls-dom';
import { showMainMenu } from './table/menu-dom';
import { paintChart } from './table/chart';
import type { Chart } from './table/chart';
import { landOnMatch, landingPx } from './table/reveal';
import { missionChart } from '../menu/landing';
import type { MatchLanding } from './table/reveal';
import type { TableStage } from './table/stage';
import { FULL_SHOT } from '../menu/shots';
import { CAMPAIGN_FLIGHT_MS, campaignFlight } from '../menu/campaign-map';
import { INTRO_SEEN_KEY, campaignEntry, parseIntroSeen } from '../menu/campaign-intro';
import { DialogueDirector, TYPING_RATE, focusRing, runDialogueTicks } from './dialogue';
import { dialogueCast, loadDialogueSettings, mountDialogueBox, mountDialogueToggle } from './dialogue-dom';
import { setupFullscreen } from './fullscreen-dom';
import { createGameAudio } from './audio';
import { SoundDirector, type SoundCue } from './sound-cues';
import { shakeCamera, worldToScreen } from '../render/camera';
import { createFieldArt, createGroundLayer, loadFieldArt } from './field-art';
import './setup.css';
import './mobile.css';
import './hud.css';
import './phone-rail.css';
import './compact-hud.css';
import { createHud } from './hud-dom';
import { campaignDressing, showCampaign } from './campaign-dom';
import { MapNavigation, NavigationPointers, PanFling, edgePanVelocity } from '../render/navigation';
import { campaignDifficulty, chooseDifficulty, parseSetupPreferences, serializeSetupPreferences, SETUP_STORAGE_KEY } from '../menu/preferences';
import type { SetupPreferences } from '../menu/preferences';
// The authored maps for modes with no generated geometry (escort/ctf), bundled as raw
// text at build time (Vite `?raw`) so the solo launch stays synchronous — no fetch. Fed
// straight to the core `parseMapData` loader.

/** Fixed simulation step, matching the core's constant-dt contract (~60 Hz). */
const FIXED_DT = 1 / 60;
/** Spiral-of-death guard: at most this many catch-up steps per rendered frame. */
const MAX_STEPS = 5;
/** Delay before the game-over action row accepts taps, so a stray buzzer-tap can't dismiss it. */
const RESULT_BUTTON_DELAY_MS = 500;

const canvasEl = document.getElementById('game');
if (!(canvasEl instanceof HTMLCanvasElement)) {
  throw new Error('missing #game canvas element');
}
const canvas = canvasEl;
const ctx = canvas.getContext('2d');
if (ctx === null) {
  throw new Error('2d canvas context unavailable');
}
const surface = ctx as Canvas2D & HudSurface;

/**
 * The in-match layers stacked over the game canvas, in paint order: the fog of war, then
 * a transparent overlay canvas for everything drawn above the fog (regions, routes, the
 * grab ring, owner badges). The fog is its own small canvas (one pixel per fog
 * cell) that the browser's compositor scales over the world, so the full-screen smoothed
 * stretch and blend no longer runs on the main thread every frame. Both are shown only
 * while a match runs and never take input.
 */
const fogBox = document.createElement('div');
fogBox.id = 'fog-layer';
fogBox.hidden = true;
const fogCanvas = document.createElement('canvas');
fogBox.appendChild(fogCanvas);
const overlay = document.createElement('canvas');
overlay.id = 'game-overlay';
overlay.hidden = true;
canvas.after(fogBox, overlay);
const overlayCtx = overlay.getContext('2d');
if (overlayCtx === null) {
  throw new Error('2d canvas context unavailable');
}
const overlaySurface = overlayCtx as Canvas2D & HudSurface;

function setMatchLayersVisible(visible: boolean): void {
  fogBox.hidden = !visible;
  overlay.hidden = !visible;
  overlayCtx!.clearRect(0, 0, overlay.width, overlay.height);
}

/**
 * The fog overlay's surface: each frame's fog image goes into the fog canvas, which is
 * placed by CSS so its `src` rectangle covers `dest` (device pixels of the game canvas)
 * and clipped to `dest` by its box; the compositor smooths the stretch.
 */
let fogProjection: { src: FogRect; dest: FogRect } | null = null;

function createFogSurface(): FogImageSurface {
  const fogCtx = fogCanvas.getContext('2d');
  if (fogCtx === null) throw new Error('2d canvas context unavailable');
  let data: ImageData | null = null;
  let placed = '';
  return {
    drawFog(pixels, cols, rows, src, dest) {
      if (data === null || data.width !== cols || data.height !== rows) {
        fogCanvas.width = cols;
        fogCanvas.height = rows;
        data = fogCtx.createImageData(cols, rows);
      }
      data.data.set(pixels);
      fogCtx.putImageData(data, 0, 0);
      const ratio = canvas.width / (canvas.clientWidth || 1);
      const sx = dest.width / src.width / ratio;
      const sy = dest.height / src.height / ratio;
      const placement = `${dest.x} ${dest.y} ${dest.width} ${dest.height} ${src.x} ${src.y} ${sx} ${sy}`;
      if (placement === placed) return;
      placed = placement;
      fogProjection = { src: { ...src }, dest: { ...dest } };
      fogBox.style.left = `${canvas.offsetLeft + dest.x / ratio}px`;
      fogBox.style.top = `${canvas.offsetTop + dest.y / ratio}px`;
      fogBox.style.width = `${dest.width / ratio}px`;
      fogBox.style.height = `${dest.height / ratio}px`;
      fogCanvas.style.transform = `translate(${-src.x * sx}px, ${-src.y * sy}px) scale(${sx}, ${sy})`;
    },
  };
}
const fogSurface = createFogSurface();

/**
 * The unscouted-ground mask of a hidden map (see `unseenMaskPixels`): a small canvas, one
 * pixel per fog cell, refilled only when the viewer's side scouts more, drawn over the
 * field (or cut out of the overlay with `erase`) along with the margin past the map's edges.
 */
function createUnseenMask(): { draw(target: CanvasRenderingContext2D, fog: FogField, cam: Camera, erase: boolean): void } {
  const maskCanvas = document.createElement('canvas');
  const maskCtx = maskCanvas.getContext('2d');
  if (maskCtx === null) throw new Error('2d canvas context unavailable');
  let pixels: Uint8ClampedArray | undefined;
  let padded = new Uint8ClampedArray(0);
  let key = '';
  return {
    draw(target, fog, cam, erase) {
      const rects = fogImageRects(cam, fog.cols, fog.rows, fog.cellSize);
      if (rects === null) return;
      const next = `${fog.scoutedCount ?? ''}/${cam.flip}/${fog.cols}x${fog.rows}`;
      // A one-pixel border repeating the edge keeps smoothing from fading the mask at the map's edges.
      const w = fog.cols + 2;
      const h = fog.rows + 2;
      if (next !== key || fog.scoutedCount === null) {
        key = next;
        pixels = unseenMaskPixels(fog, cam.flip === true, pixels);
        if (padded.length !== w * h * 4) padded = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++) {
          const sy = Math.min(fog.rows - 1, Math.max(0, y - 1));
          for (let x = 0; x < w; x++) {
            const sx = Math.min(fog.cols - 1, Math.max(0, x - 1));
            const from = (sy * fog.cols + sx) * 4;
            const to = (y * w + x) * 4;
            padded[to] = pixels[from]!;
            padded[to + 1] = pixels[from + 1]!;
            padded[to + 2] = pixels[from + 2]!;
            padded[to + 3] = pixels[from + 3]!;
          }
        }
        if (maskCanvas.width !== w || maskCanvas.height !== h) {
          maskCanvas.width = w;
          maskCanvas.height = h;
        }
        maskCtx.putImageData(new ImageData(padded as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
      }
      const dest = rects.dest;
      const src = { ...rects.src, x: rects.src.x + 1, y: rects.src.y + 1 };
      target.save();
      target.imageSmoothingEnabled = true;
      if (erase) target.globalCompositeOperation = 'destination-out';
      target.drawImage(maskCanvas, src.x, src.y, src.width, src.height, dest.x, dest.y, dest.width, dest.height);
      // Nothing of the map spills past its edges either (art that overhangs them, patches cut by them).
      target.fillStyle = COLORS.background;
      const { width, height } = target.canvas;
      const right = dest.x + dest.width;
      const bottom = dest.y + dest.height;
      target.fillRect(0, 0, width, dest.y);
      target.fillRect(0, bottom, width, height - bottom);
      target.fillRect(0, dest.y, dest.x, dest.height);
      target.fillRect(right, dest.y, width - right, dest.height);
      target.restore();
    },
  };
}

const hudRoot = document.getElementById('hud');
if (hudRoot === null) {
  throw new Error('missing #hud element');
}
const hud = createHud(hudRoot);
/** Game sound for every match; unlocked by the first press, muted by the saved setting. */
const audio = createGameAudio(loadFxPrefs());

const fieldArt = createFieldArt(ctx);
const groundLayer = createGroundLayer(ctx);

const coarsePointer = window.matchMedia('(any-pointer: coarse)');
const renderScale = new RenderScale();

function resize(): void {
  const scale = renderScale.scale(window.devicePixelRatio || 1, coarsePointer.matches);
  canvas.width = Math.floor(canvas.clientWidth * scale);
  canvas.height = Math.floor(canvas.clientHeight * scale);
  overlay.width = canvas.width;
  overlay.height = canvas.height;
}
resize();
window.addEventListener('resize', resize);
setupFullscreen(hudRoot!, resize);

/**
 * Map a pointer's client (CSS-pixel) coordinates into the canvas backing store
 * (device pixels). The canvas fits its work against the backing-store size, so
 * client coordinates are scaled up by the backing-store ratio (= devicePixelRatio)
 * before use. A zero-sized canvas (not yet laid out) yields the origin rather than
 * `NaN`. Shared by the in-match world projection and the menu's screen hit-testing.
 */
function clientToCanvas(clientX: number, clientY: number): Vec2 {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
  return {
    x: (clientX - rect.left) * (canvas.width / rect.width),
    y: (clientY - rect.top) * (canvas.height / rect.height),
  };
}

/**
 * The turn source a match loop drives each frame: queue the local human's orders
 * and advance the due simulation ticks. `NetClient` (online) and
 * `SinglePlayerDriver` (vs AI) both satisfy it, so the loop is mode-agnostic.
 */
interface MatchDriver {
  queueOrder(order: MoveOrder): void;
  runFrame(sim: Simulation, dt: number, maxTicks: number): number;
}

/**
 * Run one match to the screen: wire the thumb gesture for `localTeam` into the
 * driver, then drive the fixed-timestep loop, rendering the sim, the local team's
 * routes, the gesture preview, and the HUD each frame. Only solo matches pause
 * when the in-match menu opens.
 *
 * Returns a `stop()` that tears the match down (halts the loop, removes its pointer
 * listeners, releases any capture) so the surface can be handed to another screen. If
 * `onQuit` is given, Leave match and the result screen's exit action stop the
 * loop and return through the caller's cleanup.
 */
function runMatch(params: {
  sim: Simulation;
  /** Authored map identity: civilian vehicle silhouettes, and which missions ask for groups (the split hint). */
  presentationId?: string;
  world: { width: number; height: number };
  localTeam: SideId;
  timeLimit: number;
  /** Authored result-banner lines keyed by end reason (the definition's `ruleset.hud.outcomes`). */
  outcomes: Record<string, string> | undefined;
  /** The definition's ruleset and capture clock, for the HUD's loss warnings (`hudRules`). */
  rules?: ReturnType<typeof hudRules> & { armed?: (id: string) => boolean };
  /** Rings round units at the distance each notices the other side (the definition's `ruleset.hud.sightRings`). */
  sightRings?: readonly { entityId: string; radius: number; watches: SideId }[];
  /** Solo campaign mission or a recording of one. */
  campaign: boolean;
  /** Characters speak (campaign missions only). */
  characters: boolean;
  /** Ground kept on show under dark fog besides the objectives (a satellite's road and name). */
  fogLandmarks?: readonly { pos: Vec2; radius: number }[];
  driver: MatchDriver;
  pauseOnMenu: boolean;
  campaignSpeed?: CampaignSpeedController;
  isDisconnected: () => boolean;
  /** Called once, the first frame the match resolves; unused by the online/solo paths. */
  onResolved?: (result: MatchResult) => void;
  /**
   * Offer Leave match and call this after tearing the match down.
   * Online play also closes its socket.
   */
  onQuit?: () => void;
  /**
   * If given, show a "Play again" button on the result screen and call this when it is
   * tapped (after tearing the match down). Solo passes a relaunch; online omits it.
   */
  onRestart?: () => void;
  /** If given, a win offers "Next mission" on the result screen and calls this (campaign only). */
  onNext?: () => void;
  /** Where the exit goes, for its label: the main menu (default) or the campaign map. */
  exitTo?: 'menu' | 'map';
  /** A recorded match played back: no one is learning the controls, so no one-time hints. */
  replay?: true;
  /** The AI's attack intents to telegraph each frame (the easy tier only). */
  aiIntents?: () => readonly AttackIntent[];
}): () => void {
  loadFieldArt();
  const { sim, world, localTeam, timeLimit, outcomes, sightRings, driver, isDisconnected, onResolved, onQuit, onRestart } = params;
  const clock = new MatchClock(params.pauseOnMenu);
  const nowSeconds = () => clock.at(performance.now()) / 1000;
  const speedControl = params.campaignSpeed?.enabled ? mountCampaignSpeedControl(hudRoot!, params.campaignSpeed) : undefined;
  /** Every local-side dot seen in play (starting force, waves and respawns), which the result screen's stars are rated against. */
  const fielded = new Set<number>();

  const gesture = new Gesture(
    localTeam, { panBeforeHold: true },
    (center, radius) => pressGrab().ids(ringIds(sim.dots, localTeam, center, radius)),
    (point, reach) => (pressLocked.length > 0 ? null : snapGrab(point, reach)),
    (center, radius) => (pressLocked.length > 0 ? null : pressGrab().company(companiesInRing(sim.dots, localTeam, center, radius), ringIds(sim.dots, localTeam, center, radius))),
    unitFollower(() => (pressLocked.length > 0 ? [] : sim.dots), localTeam),
  );
  /** Draw a guide to the selected troops beyond this distance in CSS pixels. */
  const NEAREST_REACH_PX = 40;
  if (THUMB_SELECT === 'nearest') {
    // Every hold (touch, mouse or pen) takes the men nearest the press, more the longer the hold.
    gesture.setNearest((at) => (pressLocked.length > 0 ? { ids: [], starts: [] } : rankNearest(sim.dots, localTeam, at, press.reach, 'company')));
  }
  /** Where the last order was dropped (world), how many it sent and when (rAF seconds), for the drop mark. */
  let dropMark: { at: Vec2; count: number; t: number; path: readonly Vec2[]; from?: Vec2; kind: 'radius' | 'all'; seed: number } | null = null;
  /** Players who ask for reduced motion get still pencil marks: no drawing-on, no closing-in. */
  const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** The current gesture's pencil seed (each press draws its own hand-made marks), and when its ring and touch pin first showed (s). */
  let gestureSeed = 0;
  let ringShownAt: number | null = null;
  let pinShownAt: number | null = null;
  void loadCanvasFonts();
  /** The selection label as last drawn, for the dev-only probe handle. */
  let shownSelection: { label: string; grabbed: number; nearest?: { count: number; total: number } } | null = null;
  /** How many dots the in-progress gesture would move if released now (the same rule the order uses). */
  function grabbedCount(preview: ReturnType<Gesture['preview']>): number {
    if (!preview.active) return 0;
    if (preview.ids !== undefined) {
      const frozen = new Set(preview.ids);
      return sim.dots.filter(dot => frozen.has(dot.id) && grabbable(dot, localTeam)).length;
    }
    if (preview.center === null) return 0;
    if (preview.unitId !== undefined) return sim.dots.filter(dot => dot.id === preview.unitId && grabbable(dot, localTeam)).length;
    if (preview.kind === 'all') return sim.dots.filter(dot => grabbable(dot, localTeam)).length;
    return pressGrab().ids(ringIds(sim.dots, localTeam, preview.center, preview.radius)).length;
  }
  /** Where the current press landed and how near counts as on a unit, for {@link pressGrab}. */
  let press: { at: Vec2; reach: number } = { at: { x: 0, y: 0 }, reach: 0 };
  /** What an area grab keeps: soldiers, not the civilians among them, unless the press is on one. */
  const pressGrab = () => areaGrab(sim.dots, localTeam, press.at, press.reach);
  /** A near miss's company, as an area grab keeps it of the unit the miss was aimed at. */
  function snapGrab(point: Vec2, reach: number) {
    const aimed = unitFollower(() => sim.dots, localTeam).nearest(point, reach);
    return pressGrab().company(nearestGroup(sim.dots, localTeam, point, reach), aimed === null ? [] : [aimed]);
  }
  /** Ids of own units under the current press that take no orders (scripted marches, guards). */
  let pressLocked: number[] = [];
  /** The first still-living locked unit pressed, looked up live so its ring follows it. */
  const pressedLocked = () => sim.dots.find(dot => pressLocked.includes(dot.id) && dot.hp > 0);
  /** Own locked units a ring covers (centre within the ring, as an order's ring tests). */
  const lockedInRing = (center: Vec2, radius: number) =>
    unorderableUnits(sim.dots, localTeam).filter(dot => Math.hypot(dot.pos.x - center.x, dot.pos.y - center.y) <= radius);
  /** The last refused order, shown fading where it was given (rAF seconds). */
  let refusal: { kind: 'empty' | 'locked'; center: Vec2; radius: number; at: number } | null = null;
  function refuse(kind: 'empty' | 'locked', center: Vec2, radius: number): void {
    refusal = { kind, center, radius, at: nowSeconds() };
    audio.play([{ kind, gain: 1, pitch: 1 }]);
  }
  // Hidden matches share the local side's scouted cells with its pathfinder.
  const unseenMask = createUnseenMask();
  const fog = new FogField({ world, localTeam, knowledge: sim.knowledgeOf(localTeam) });
  /**
   * Sites the fog keeps off: villages always (on a known map they show like the points), and on
   * a hidden map, once seen, each flag's base, the cart and muster grounds too (renderFog skips unscouted ones).
   */
  const landmarks = (): { pos: Vec2; radius: number }[] => {
    const villages = sim.villages.map((v) => ({ pos: v.site.pos, radius: v.site.radius + 9 }));
    return fog.dark ? [...sim.flags.map((f) => ({ pos: f.home, radius: 12 })), ...sim.payloads.map((p) => ({ pos: p.pos, radius: p.radius })), ...villages, ...(params.fogLandmarks ?? [])] : villages;
  };
  /** Villages changing hands: a notice on the HUD and a ring flashed on the village. */
  const villageNews = new VillageNews(localTeam);
  /** Owned villages (prototype) see round themselves like owned points. */
  const sightPoints = () => sim.villages.length === 0 ? sim.capturePoints
    : [...sim.capturePoints, ...sim.villages.map((v) => ({ pos: v.site.pos, radius: v.site.radius, owner: v.owner }))];
  /** Hit flashes, death pops, stains, capture bursts and shake; render-only, read from the sim. */
  const effects = new BattleEffects({
    localSide: localTeam,
    // What the mission needs kept alive: our civilians (wagons, stragglers) and wounded.
    isPrecious: (dot) => dot.side === localTeam && dot.wild !== true && (dot.role === 'civilian' || dot.wounded === true),
  });
  const sound = new SoundDirector(localTeam);
  /** The result sting, held until after the deciding frame's own sounds (the last capture). */
  let endSting: SoundCue[] = [];
  const touchScreen = window.matchMedia('(pointer: coarse)').matches;
  const fxPrefs = mountFxControls(hudRoot!, (prefs) => {
    effects.shakeEnabled = prefs.shake;
    audio.settings(prefs);
  });
  // Characters speak in missions; only the solo campaign (not online, not a replay) pauses for their orders.
  const canPauseForOrders = params.campaignSpeed?.enabled === true && params.replay !== true;
  const dialogue = params.characters
    ? new DialogueDirector({
      canPause: canPauseForOrders,
      pauseForOrders: loadDialogueSettings().pauseForOrders,
      cast: dialogueCast(import.meta.env.BASE_URL),
      typingRate: typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? Infinity : TYPING_RATE,
    })
    : null;
  let dialogueBox = dialogue === null ? null : mountDialogueBox(hudRoot!, () => dialogue.advance(nowSeconds()), () => dialogue.blocking && !hud.menuOpen);
  let dialogueToggle = dialogue !== null && canPauseForOrders ? mountDialogueToggle(hudRoot!, (settings) => dialogue.setPauseForOrders(settings.pauseForOrders, nowSeconds())) : null;
  /** The current objective's counters, written over their places on the map (from the last HUD model). */
  let mapCounters: HudMapCounterModel[] = [];
  let dialogueSeen = 0;
  /** Hand the director every line said since the last call; true while an order holds play. */
  const hearDialogue = (): boolean => {
    const fresh = sim.getDialogue(dialogueSeen);
    if (fresh.length === 0) return dialogue!.blocking;
    dialogueSeen += fresh.length;
    dialogue!.receive(fresh, { now: nowSeconds(), holding: playerHolding() });
    return dialogue!.blocking;
  };
  effects.shakeEnabled = fxPrefs.shake;
  audio.scene('match');
  audio.settings(fxPrefs);
  const navigation = new MapNavigation(world, localTeam === 'B' && sim.courseAttacker === undefined);
  let boardResets = sim.getBoardResets();
  let deliveryRound = 0;
  let deliveredAt = -Infinity;
  function focusArmy(): void {
    navigation.reset();
    const army = sim.dots.filter(dot => dot.side === localTeam);
    // Leave a little room beyond the opening army so the midfield fence
    // fits on wide screens and the flank villages stay within reach.
    const v = { width: canvas.clientWidth, height: canvas.clientHeight };
    const fit = fitCamera(world, v).scale;
    const base = navigation.camera(v).scale / navigation.zoom;
    const zoom = sim.setupBarrier ? 1.75 : 2;
    navigation.zoom = base > 0 ? Math.max(1, (zoom * fit) / base) : zoom;
    if (army.length) navigation.center = {
      x: army.reduce((sum, dot) => sum + dot.pos.x, 0) / army.length,
      y: army.reduce((sum, dot) => sum + dot.pos.y, 0) / army.length,
    };
  }
  if (canvas.clientWidth < 700 || sim.courseAttacker !== undefined) focusArmy();
  const pointers = new NavigationPointers();
  let activePointerId: number | null = null;
  let lastPointer: Vec2 | null = null;
  let activePointerType = '';
  /** Which way a touch drag's aim turns near the top edge, fixed at the press so it never flips across the finger. */
  let thumbTurn: 1 | -1 = -1;
  /** Where the active drag aims (canvas CSS px): the pointer, or off the finger on touch (see `input/thumb`). */
  function aimOf(point: Vec2): Vec2 { return activePoint(point, cssViewport(), activePointerType, thumbTurn); }
  /** The finger and the point it aims at (CSS px) while a touch drag draws a route; drives the loupe. */
  let thumb: { finger: Vec2; active: Vec2 } | null = null;
  /**
   * Magnify the ground under a touch drag's aim point in a ring beside it (never under
   * the finger), copied from the field and overlay canvases as already drawn this frame.
   */
  function drawLoupe(at: { finger: Vec2; active: Vec2 }, ratio: number): void {
    const ctx = overlayCtx!;
    const r = LOUPE_RADIUS_PX;
    const c = loupePlacement(at.active, at.finger, cssViewport(), r);
    const half = (r / LOUPE_ZOOM) * ratio;
    const sx = at.active.x * ratio - half;
    const sy = at.active.y * ratio - half;
    const dx = (c.x - r) * ratio;
    const dy = (c.y - r) * ratio;
    ctx.save();
    ctx.beginPath();
    ctx.arc(c.x * ratio, c.y * ratio, r * ratio, 0, Math.PI * 2);
    ctx.fillStyle = '#f4f0e6';
    ctx.fill();
    ctx.clip();
    ctx.drawImage(canvas, sx, sy, half * 2, half * 2, dx, dy, r * 2 * ratio, r * 2 * ratio);
    // Composite the same fog crop between the field and its public overlays.
    if (fogProjection !== null) {
      const { src, dest } = fogProjection;
      ctx.save();
      ctx.translate(dx, dy);
      ctx.scale(LOUPE_ZOOM, LOUPE_ZOOM);
      ctx.beginPath();
      ctx.rect(dest.x - sx, dest.y - sy, dest.width, dest.height);
      ctx.clip();
      ctx.drawImage(fogCanvas, src.x, src.y, src.width, src.height, dest.x - sx, dest.y - sy, dest.width, dest.height);
      ctx.restore();
    }
    ctx.drawImage(overlay, sx, sy, half * 2, half * 2, dx, dy, r * 2 * ratio, r * 2 * ratio);
    ctx.restore();
    const rim = { ink: LOUPE_INK, alpha: 0.9, width: 1.8 * ratio, seed: gestureSeed + 9, scale: ratio };
    sketchRing(overlaySurface, c.x * ratio, c.y * ratio, r * ratio, rim);
    const cross = { ...rim, width: 1.3 * ratio, overshoot: 1.5 * ratio };
    sketchStroke(overlaySurface, [{ x: (c.x - 6) * ratio, y: c.y * ratio }, { x: (c.x + 6) * ratio, y: c.y * ratio }], { ...cross, seed: rim.seed + 1 });
    sketchStroke(overlaySurface, [{ x: c.x * ratio, y: (c.y - 6) * ratio }, { x: c.x * ratio, y: (c.y + 6) * ratio }], { ...cross, seed: rim.seed + 2 });
    // The aim point itself, so the eye can find it beside the thumb.
    ctx.beginPath();
    ctx.arc(at.active.x * ratio, at.active.y * ratio, 3 * ratio, 0, Math.PI * 2);
    ctx.fillStyle = '#26313b';
    ctx.fill();
  }
  /** The drop point's colour: the player's own blue, as coloured pencil. */
  const DROP_INK = '#254d85';
  /** The loupe's rim: graphite. */
  const LOUPE_INK = '#26313b';
  /** The paper the pencil marks sit on, behind text that must stay readable. */
  const PAPER = '#f4f0e6';
  /** The touch pin's radius (CSS px). */
  const PIN_PX = 11;
  /**
   * On a touch drag, a pencilled pin where the men will go — a hatched circle with a cross —
   * and a dotted pencil thread from the finger to it, so the offset reads as "they go to the
   * pin, not under my finger". `drawn` is how much the pencil has drawn yet. Overlay scaled to CSS px.
   */
  function drawDropPin(at: { finger: Vec2; active: Vec2 }, drawn: number): void {
    const ctx = overlaySurface;
    const dx = at.finger.x - at.active.x, dy = at.finger.y - at.active.y;
    const gap = Math.hypot(dx, dy);
    const pencil = { ink: DROP_INK, alpha: 0.9, width: 2.4, seed: gestureSeed + 3, progress: drawn };
    if (gap > PIN_PX + 4) {
      const edge = { x: at.active.x + (dx / gap) * (PIN_PX + 2), y: at.active.y + (dy / gap) * (PIN_PX + 2) };
      sketchStroke(ctx, [edge, at.finger], { ...pencil, alpha: 0.6, width: 1.5, dash: [3, 4], overshoot: 0 });
    }
    sketchHatch(ctx, at.active.x, at.active.y, PIN_PX - 1, { ...pencil, alpha: 0.3, width: 0.9, spacing: 3 });
    sketchRing(ctx, at.active.x, at.active.y, PIN_PX, pencil);
    sketchCross(ctx, at.active.x, at.active.y, 4, { ...pencil, width: 1.6, seed: pencil.seed + 20, overshoot: 1.5 });
  }
  /**
   * The mark an order leaves where it was dropped (CSS px): a pencil ring closing in round a
   * pencil cross, smudging as it fades, with how many it sent written beside it by hand.
   * Overlay scaled to CSS px.
   */
  function drawDropMark(at: Vec2, mark: { radius: number; alpha: number }, count: number, seed: number, drawn: number): void {
    const ctx = overlaySurface;
    const smudge = 1 + 0.6 * (1 - mark.alpha);
    const pencil = { ink: DROP_INK, alpha: 0.95 * mark.alpha, width: 2.6 * smudge, seed, progress: drawn };
    sketchRing(ctx, at.x, at.y, mark.radius, pencil);
    sketchCross(ctx, at.x, at.y, 3.5, { ...pencil, width: 1.8 * smudge, seed: seed + 40, overshoot: 1.5 });
    const c = overlayCtx!;
    c.save();
    c.globalAlpha = mark.alpha;
    c.font = `700 17px ${HAND}`;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    c.lineWidth = 3;
    c.strokeStyle = PAPER;
    c.fillStyle = DROP_INK;
    c.strokeText(String(count), at.x + mark.radius + 5, at.y);
    c.fillText(String(count), at.x + mark.radius + 5, at.y);
    c.restore();
  }
  /** The selection label's count and hint sizes (CSS px): big enough to read at a glance by the finger. */
  const LABEL_COUNT_PX = 22, LABEL_HINT_PX = 13;
  /** The HUD top bar's height (CSS px, 60 on desktop and less on phones): the label never goes under it. */
  const TOP_BAR_PX = 64;
  /**
   * Draw the selection label for a grab at `anchor` (CSS px): the count large, the hint small
   * under it, placed by input's `labelPlacement` clear of the fingertip, the loupe and the
   * top bar. Expects the overlay already scaled to CSS px.
   */
  function drawSelectionLabel(count: string, hint: string | null, taken: boolean, anchor: Vec2, meter: MeterInput | null = null): void {
    const ctx = overlayCtx!;
    ctx.font = `700 ${LABEL_COUNT_PX}px ${HAND}`;
    const countWidth = ctx.measureText(count).width;
    ctx.font = `400 ${LABEL_HINT_PX}px ${HAND}`;
    const hintWidth = hint === null ? 0 : ctx.measureText(hint).width;
    const w = Math.max(countWidth, hintWidth, meter === null ? 0 : METER_W) + 28;
    const h = LABEL_COUNT_PX + 14 + (hint === null ? 0 : LABEL_HINT_PX + 4) + (meter === null ? 0 : METER_H);
    const finger = activePointerType === 'touch' ? lastPointer : null;
    const loupe = thumb !== null ? [{ ...loupePlacement(thumb.active, thumb.finger, cssViewport()), r: LOUPE_RADIUS_PX + 4 }] : [];
    // Laid out below the top bar, which covers the canvas's top edge.
    const top = TOP_BAR_PX;
    const lift = (p: Vec2) => ({ x: p.x, y: p.y - top });
    const view = cssViewport();
    const at = labelPlacement(lift(anchor), finger === null ? null : lift(finger), { width: w, height: h }, { width: view.width, height: view.height - top }, loupe.map(c => ({ ...lift(c), r: c.r })));
    const x = at.x, y = at.y + top;
    ctx.save();
    // A slip of paper with a pencilled edge, so the count reads over any ground.
    ctx.fillStyle = 'rgba(244, 240, 230, 0.94)';
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
    sketchBox(overlaySurface, x - w / 2, y - h / 2, w, h, { ink: taken ? '#254d85' : '#c4302b', alpha: 0.85, width: 1.7, seed: gestureSeed + 50, overshoot: 4 });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `700 ${LABEL_COUNT_PX}px ${HAND}`;
    ctx.fillStyle = taken ? '#254d85' : '#c4302b';
    ctx.fillText(count, x, y - h / 2 + 5);
    if (hint !== null) {
      ctx.font = `400 ${LABEL_HINT_PX}px ${HAND}`;
      ctx.fillStyle = '#3b4a5a';
      ctx.fillText(hint, x, y - h / 2 + 5 + LABEL_COUNT_PX + 3);
    }
    if (meter !== null) drawMeter(meter, x - METER_W / 2, y + h / 2 - METER_H + 2);
    ctx.restore();
  }
  /**
   * A faint pencilled pointer from a nearest-first press to the men it is taking, so a press far
   * from them shows at once which group the hold is gathering. Nothing when the press is within a
   * fingertip of them. Overlay scaled to CSS px.
   */
  function drawGrabPointer(from: Vec2, taken: readonly Vec2[], drawn: number): void {
    if (taken.length === 0) return;
    const cam = navigation.camera(cssViewport());
    const men = taken.map((at) => worldToScreen(cam, at));
    const to = { x: men.reduce((sum, p) => sum + p.x, 0) / men.length, y: men.reduce((sum, p) => sum + p.y, 0) / men.length };
    const nearest = Math.min(...men.map((p) => Math.hypot(p.x - from.x, p.y - from.y)));
    const gap = Math.hypot(to.x - from.x, to.y - from.y);
    if (nearest <= NEAREST_REACH_PX || gap <= NEAREST_REACH_PX) return;
    const ux = (to.x - from.x) / gap, uy = (to.y - from.y) / gap;
    const start = { x: from.x + ux * 14, y: from.y + uy * 14 };
    const tip = { x: to.x - ux * 12, y: to.y - uy * 12 };
    const pencil = { ink: '#254d85', alpha: 0.45, width: 1.4, seed: gestureSeed + 40, progress: drawn };
    sketchStroke(overlaySurface, [start, tip], { ...pencil, dash: [5, 4], overshoot: 0 });
    if (drawn >= 1) sketchArrowhead(overlaySurface, start, tip, 7, 4, pencil);
  }
  /** The nearest-first hold meter's size inside the label (CSS px): the bar and its tick numbers. */
  const METER_W = 150, METER_H = 30, METER_BAR = 9;
  /**
   * Draw the nearest-first hold meter with its left edge at x and top at y (CSS px): a pencilled
   * bar that fills as the hold takes more men, ticks at 2 / 6 / 12 / 18 / 24 / all, those the
   * army cannot reach greyed, and the tick just reached inked bold.
   */
  function drawMeter(meter: MeterInput, x: number, y: number): void {
    const ctx = overlayCtx!;
    const layout = meterLayout(meter);
    const ink = '#254d85';
    ctx.fillStyle = 'rgba(37, 77, 133, 0.28)';
    ctx.fillRect(x, y, METER_W * layout.fill, METER_BAR);
    // Pencil hatching over the filled part, so it reads as shading, not a flat bar.
    ctx.strokeStyle = 'rgba(37, 77, 133, 0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let hx = x + 3; hx < x + METER_W * layout.fill; hx += 4) { ctx.moveTo(hx, y + METER_BAR); ctx.lineTo(hx + 3, y); }
    ctx.stroke();
    sketchBox(overlaySurface, x, y, METER_W, METER_BAR, { ink, alpha: 0.8, width: 1.3, seed: gestureSeed + 70, overshoot: 2 });
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tick of layout.ticks) {
      const tx = x + METER_W * tick.at;
      const alpha = tick.reachable ? (tick.reached ? 0.95 : 0.6) : 0.2;
      sketchStroke(overlaySurface, [{ x: tx, y: y - 3 }, { x: tx, y: y + METER_BAR + 3 }], { ink: tick.reachable ? ink : '#6b6b6b', alpha, width: tick.current ? 2.2 : 1.2, seed: gestureSeed + 80 + tick.value });
      ctx.font = `${tick.current ? 700 : 400} 11px ${HAND}`;
      ctx.fillStyle = tick.reachable ? (tick.current ? ink : '#3b4a5a') : 'rgba(107, 107, 107, 0.45)';
      ctx.fillText(tick.label, tx, y + METER_BAR + 4);
    }
  }
  function localToWorld(point: Vec2): Vec2 { return screenToWorld(navigation.camera(cssViewport()), point); }
  /** The pointer last seen over the canvas, for edge panning; null once it leaves. */
  let hover: { point: Vec2; pointerType: string } | null = null;
  const cssViewport = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  /** Whether an order held play on the previous frame, to spot a pause opening. */
  let pausedLastFrame = false;
  /** A finger or button is down on the field: an order gesture, a pinch or a map pan. */
  function playerHolding(): boolean { return activePointerId !== null || pointers.points.size > 0; }
  function cancelOrder(): void { gesture.cancel(); activePointerId = null; lastPointer = null; thumb = null; pressLocked = []; }
  /** Screen origin for a drag that starts before the selection indicator appears. */
  let panOrigin: Vec2 = { x: 0, y: 0 };
  let panFinger: { id: number; at: Vec2 } | null = null;
  /** Momentum once fingers that were dragging the map lift. */
  const fling = new PanFling();
  /** Flips once the match resolves; gates the one-shot `onResolved` and the MENU button. */
  let resolved = false;
  /** When the match resolved (rAF ms), so the action row can arm after a short input-lock. */
  let resolvedAtMs = 0;
  /** Set by `stop()`; halts the loop and marks the listeners removed (idempotent teardown). */
  let stopped = false;

  /**
   * The camera for the current backing-store size (device-pixel coordinates).
   * Team B's view is flipped 180° about the world center so each player fights
   * with their own base near them (the map is 180°-rotationally symmetric, so
   * the flipped view overlays the same terrain). Render and pointer input share
   * this one camera, so the flip keeps the thumb gesture landing under the finger.
   */
  function camera(): Camera {
    // Backing dimensions round independently at fractional browser zoom. Cover both exactly.
    if (!touchScreen) return navigation.camera(canvas);
    const cam = navigation.camera(cssViewport());
    const ratio = canvas.width / (canvas.clientWidth || 1);
    return { ...cam, scale: cam.scale * ratio, offsetX: cam.offsetX * ratio, offsetY: cam.offsetY * ratio };
  }

  /** Map a pointer's client coordinates into world space via the current camera. */
  function pointerToWorld(clientX: number, clientY: number): Vec2 {
    return screenToWorld(camera(), clientToCanvas(clientX, clientY));
  }

  // Gesture timing reads `performance.now()` (not `event.timeStamp`) so it shares
  // one clock origin with the requestAnimationFrame timestamp that drives the ring
  // preview — Safari reports `event.timeStamp` on a different (epoch) origin. The
  // handlers are named (not inline) so `stop()` can remove them by reference.
  function onPointerDown(e: PointerEvent): void {
    // On the result screen the sim is frozen and the DOM HUD's result actions own input;
    // swallow every canvas tap so a stray tap on the frozen battlefield does nothing.
    if (hud.menuOpen || sim.getMatchResult() !== null) return;
    if (e.button !== 0) return;
    const point = localPointer(e);
    hover = { point, pointerType: e.pointerType };
    pointers.down(e.pointerId, point);
    canvas.setPointerCapture(e.pointerId);
    fling.stop();
    const scale = navigation.camera(cssViewport()).scale;
    const pos = pointerToWorld(e.clientX, e.clientY);
    if (pointers.navigating) {
      cancelOrder();
      // A second finger turns a one-finger pan into a pinch; the fling follows the pair from here.
      panFinger = null;
      const pair = pointers.pair();
      if (pair) fling.track(pair.center, nowSeconds());
      return;
    }
    activePointerId = e.pointerId;
    activePointerType = e.pointerType;
    lastPointer = point;
    thumbTurn = thumbSide(point, cssViewport());
    gesture.setScreenScale(1 / Math.max(scale, 0.001));
    const unit = navigation.zoom > 1 ? hitOwnedUnit(sim.dots, localTeam, pos, 4 / Math.max(scale, 0.001)) : undefined;
    // A press counts as on a locked unit only when no unit that takes orders is under it too.
    const touch = 6 / Math.max(scale, 0.001);
    pressLocked = gesture.hasFixedSelection || unit || hitOwnedUnit(sim.dots, localTeam, pos, touch) ? [] : lockedUnitsAt(sim.dots, localTeam, pos, touch).map(d => d.id);
    press = { at: pos, reach: touch };
    gestureSeed = markSeed(point.x, point.y, performance.now());
    ringShownAt = null; pinShownAt = null;
    gesture.handle({ phase: 'down', pos, unit, ...(e.pointerType === 'touch' ? { touch: true as const } : {}), time: nowSeconds() });
    panOrigin = point;
    shownSelection = null;
  }
  function localPointer(e: PointerEvent): Vec2 {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  function onPointerMove(e: PointerEvent): void {
    if (hud.menuOpen) return;
    const point = localPointer(e);
    hover = { point, pointerType: e.pointerType };
    if (!pointers.points.has(e.pointerId)) return;
    const previous = pointers.points.get(e.pointerId)!;
    const before = pointers.pair();
    pointers.points.set(e.pointerId, point);
    const after = pointers.pair();
    const now = nowSeconds();
    if (pointers.navigating) {
      if (before && after) {
        navigation.transform(cssViewport(), before.center, after.center, before.distance > 1 ? after.distance / before.distance : 1);
        fling.track(after.center, now);
      } else if (pointers.points.size === 1) {
        // The finger left after a pinch keeps dragging the map.
        navigation.transform(cssViewport(), previous, point);
        fling.track(point, now);
      }
      return;
    }
    if (panFinger !== null && e.pointerId === panFinger.id) {
      navigation.transform(cssViewport(), panFinger.at, point);
      panFinger.at = point;
      fling.track(point, now);
      return;
    }
    if (e.pointerId !== activePointerId) return;
    lastPointer = point;
    // Holds and the hold-to-drag threshold read the finger; the route aims off it on touch.
    const touch = activePointerType === 'touch';
    const aim = aimOf(point);
    gesture.handle({ phase: 'move', pos: pointerToWorld(e.clientX, e.clientY), ...(touch ? { aim: localToWorld(aim) } : {}), time: now });
    if (gesture.panning) {
      cancelOrder();
      fling.track(panOrigin, now);
      navigation.transform(cssViewport(), panOrigin, point);
      fling.track(point, now);
      panFinger = { id: e.pointerId, at: point };
      return;
    }
    thumb = touch && gesture.preview(now).path.length > 0 ? { finger: point, active: aim } : null;
  }
  function releasePointer(e: PointerEvent): void {
    const dragged = pointers.navigating || panFinger?.id === e.pointerId;
    if (panFinger?.id === e.pointerId) panFinger = null;
    pointers.up(e.pointerId);
    if (pointers.points.size === 0) {
      if (dragged) fling.release(nowSeconds());
      else fling.stop();
    } else if (pointers.navigating) {
      // Fingers changed: the fling restarts from the remaining finger.
      fling.stop();
    }
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  }
  function onPointerUp(e: PointerEvent): void {
    if (e.pointerId === activePointerId && !pointers.navigating) {
      const now = nowSeconds();
      const held = gesture.preview(now);
      const dragged = held.path.length > 0;
      const count = grabbedCount(held);
      const aim = e.pointerType === 'touch' ? { aim: localToWorld(aimOf(localPointer(e))) } : {};
      const order = gesture.handle({ phase: 'up', pos: pointerToWorld(e.clientX, e.clientY), ...aim, time: now });
      if (order !== null && count > 0) {
        driver.queueOrder(order);
        dropMark = { at: { ...order.path[order.path.length - 1]! }, count, t: now, path: order.path.map(p => ({ ...p })), ...(held.from ? { from: { ...held.from } } : {}), kind: held.kind, seed: gestureSeed };
      } else if (held.center !== null && (dragged || order !== null || pressLocked.length > 0)) {
        // A drag that moves no one, or a press on units that take no orders, says so out loud.
        const locked = pressedLocked() ?? lockedInRing(held.center, held.radius)[0];
        if (locked) refuse('locked', locked.pos, locked.radius + 1);
        else refuse('empty', held.center, held.radius || press.reach);
      }
      pressLocked = [];
      activePointerId = null; lastPointer = null; thumb = null;
    }
    releasePointer(e);
  }
  function onPointerCancel(e: PointerEvent): void {
    if (!pointers.points.has(e.pointerId)) return;
    cancelOrder();
    releasePointer(e);
    if (pointers.points.size) pointers.navigating = true;
  }
  function onWheel(e: WheelEvent): void {
    if (e.currentTarget !== canvas && !e.ctrlKey) return;
    e.preventDefault();
    if (hud.menuOpen || pointers.points.size) return;
    if (!gesture.hasFixedSelection) cancelOrder();
    fling.stop();
    const rect = canvas.getBoundingClientRect();
    const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    navigation.wheel(cssViewport(), anchor, e);
  }
  /**
   * Keep the browser from treating a canvas touch as its own: iOS Safari ignores
   * `touch-action` for its edge swipe back/forward and pull-to-refresh, but stops
   * them when `touchstart` is cancelled. The canvas reads only pointer events,
   * which still fire; only the unused compatibility mouse events and click are lost.
   */
  function onTouchStart(e: TouchEvent): void {
    e.preventDefault();
  }
  function clearHover(): void { hover = null; }
  function onVisibilityChange(): void {
    if (document.visibilityState === 'hidden') clearHover();
  }
  function resetInput(): void {
    clearHover();
    cancelOrder();
    panFinger = null;
    fling.stop();
    for (const id of pointers.points.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    pointers.points.clear(); pointers.navigating = false;
  }
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onPointerCancel);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  hudRoot!.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('touchstart', onTouchStart, { passive: false });
  canvas.addEventListener('pointerleave', clearHover);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('resize', resetInput);
  window.addEventListener('blur', resetInput);
  let emptyIdleUntil = 0;
  function canSelectIdle(): boolean {
    return !params.replay && !stopped && !resolved && !hud.menuOpen && !dialogue?.blocking;
  }
  function selectIdle(): void {
    if (!canSelectIdle() || playerHolding()) return;
    const ids = idleUnitIds(sim, localTeam, world);
    gesture.selectIds(ids);
    emptyIdleUntil = ids.length === 0 ? nowSeconds() + 0.8 : 0;
    shownSelection = null;
  }
  function onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || stopped || resolved) return;
    if (event.key.toLowerCase() === 'i') {
      if (event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]')) return;
      selectIdle();
      return;
    }
    if (event.key !== 'Escape' || !onQuit) return;
    event.preventDefault();
    if (event.repeat) return;
    if (playerHolding() || gesture.hasFixedSelection) resetInput();
    else if (!hud.menuOpen && dialogue?.blocking) dialogue.advance(nowSeconds());
    else hud.toggleMenu();
  }
  window.addEventListener('keydown', onKeyDown);

  /**
   * Tear the match down: halt the loop (the `stopped` guard makes any already-scheduled
   * frame a no-op) and remove the pointer listeners, releasing a mid-drag capture so no
   * stray pointer keeps routing events to a dead loop. Idempotent.
   */
  function stop(): void {
    if (stopped) return;
    stopped = true;
    audio.scene('menu');
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('keydown', onKeyDown);
    canvas.removeEventListener('lostpointercapture', onPointerCancel);
    canvas.removeEventListener('wheel', onWheel);
    hudRoot!.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('touchstart', onTouchStart);
    canvas.removeEventListener('pointerleave', clearHover);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', resetInput);
    window.removeEventListener('blur', resetInput);
    resetInput();
    dialogueBox?.remove();
    dialogueBox = null;
    dialogueToggle?.remove();
    dialogueToggle = null;
    params.campaignSpeed?.finish();
    speedControl?.remove();
    if (import.meta.env.DEV) delete (window as unknown as { __dotsMatch?: unknown }).__dotsMatch;
    hud.setVisible(false);
    setMatchLayersVisible(false);
  }

  if (import.meta.env.DEV) {
    // Dev-server-only handle for browser probes (phone measurements, PR proofs); stripped from production builds.
    (window as unknown as { __dotsMatch?: unknown }).__dotsMatch = {
      sim, localTeam, dialogue, driver,
      selection: () => (gesture.preview(nowSeconds()).active ? shownSelection : null),
      toClient: (p: Vec2): Vec2 => {
        const rect = canvas.getBoundingClientRect();
        const q = worldToScreen(camera(), p);
        const ratio = canvas.width / (rect.width || 1);
        return { x: rect.left + q.x / ratio, y: rect.top + q.y / ratio };
      },
    };
  }
  hud.setHandlers({
    onSelectIdle: selectIdle,
    onMenuChange(open) {
      if (open) resetInput();
      clock.setMenuOpen(open, performance.now());
      hudRoot!.classList.toggle('hud-paused', clock.paused);
    },
    onMenu: () => {
      stop();
      onQuit?.();
    },
    onPlayAgain: () => {
      stop();
      onRestart?.();
    },
    onNext: () => {
      stop();
      params.onNext?.();
    },
  });
  hud.setVisible(true);
  setMatchLayersVisible(true);
  if (params.replay !== true && splitHintDue(sim.dots, localTeam, readSplitHintSeen(), params.presentationId)) {
    hud.showHint(SPLIT_HINT_TEXT, SPLIT_HINT_SECONDS);
    try { localStorage.setItem(SPLIT_HINT_KEY, '1'); } catch { /* storage blocked: shown again next time */ }
  }

  let accumulator = 0;
  let lastMs = 0;
  let started = false;

  renderScale.restart();
  function frame(wallMs: number): void {
    if (stopped) return;
    // A frame timestamp can predate a Resume event dispatched in the same frame.
    const nowMs = Math.max(lastMs, clock.at(wallMs));
    if (!started) {
      lastMs = nowMs;
      started = true;
    }
    if (renderScale.frame(wallMs, window.devicePixelRatio || 1, coarsePointer.matches)) resize();
    const delta = (nowMs - lastMs) / 1000;
    lastMs = nowMs;

    const plan = planSteps(accumulator, params.campaignSpeed?.frameDelta(delta) ?? delta, FIXED_DT, MAX_STEPS);
    // Drive the due ticks: online exchanges turns with the remote peer; solo asks
    // the local AI for team B. Either way the sim advances in lockstep. In a mission the
    // ticks run one at a time so an order pauses play on the very tick it is said; while
    // it is open no tick runs and no time is banked.
    // Where play cannot pause (online, replays) the ticks run as before and lines are heard once a frame.
    // An order held back for the player's gesture (or the moment after the last pause) pauses once they let go.
    const wasPaused = clock.paused || (dialogue !== null && canPauseForOrders && !resolved && dialogue.update(nowMs / 1000, playerHolding()));
    const executed = wasPaused ? 0
      : dialogue === null || !canPauseForOrders ? driver.runFrame(sim, FIXED_DT, plan.steps)
      : runDialogueTicks(driver, sim, FIXED_DT, plan.steps, hearDialogue);
    if (sim.courseAttacker !== undefined && boardResets !== sim.getBoardResets()) {
      boardResets = sim.getBoardResets();
      hud.setVisible(true);
      resetInput();
      dropMark = null;
      focusArmy();
    }
    if (dialogue !== null) {
      if (!canPauseForOrders) hearDialogue();
    }
    const paused = clock.paused || dialogue?.blocking === true;
    // A pause never takes the gesture in hand: the canvas keeps its pointer capture under
    // the veil, and the order lands when the finger lifts, applied as play resumes. With no
    // finger down it only forgets a first tap, so tap, veil, press is never a double tap.
    accumulator = paused ? 0 : completeSteps(plan, executed, FIXED_DT, MAX_STEPS);
    if (paused && !pausedLastFrame && !playerHolding()) cancelOrder();
    pausedLastFrame = paused;

    // Fire the one-shot resolution hook the first frame the match resolves (the
    // sim can only flip to a result inside `runFrame`); a mode uses it to flush the
    // final log, and the sim freezes itself so it never re-fires.
    if (!resolved) {
      const result = sim.getMatchResult();
      if (result !== null) {
        resolved = true;
        resolvedAtMs = nowMs;
        // The result screen owns input.
        cancelOrder();
        dialogueBox?.remove();
        dialogueBox = null;
        dialogueToggle?.remove();
        dialogueToggle = null;
        params.campaignSpeed?.finish();
        speedControl?.remove();
        effects.addTrauma(result.winner === localTeam ? 0.55 : 0.35);
        endSting = sound.result(result.winner);
        onResolved?.(result);
      }
    }

    if (canvas.width > 0 && canvas.height > 0) {
      const viewport = { width: canvas.width, height: canvas.height };
      // Edge panning: a route drag scrolls toward the edge it is pulled to, and a
      // resting mouse scrolls from the band along any edge. The drag's end is
      // re-projected through the moved camera so it stays under the pointer; a
      // press still holding (no route yet) does not pan, so its ring stays put.
      const dragPointer = lastPointer && gesture.preview(nowMs / 1000).path.length > 0 ? lastPointer : null;
      const edgePointer = dragPointer ? { point: dragPointer, pointerType: activePointerType }
        : activePointerId === null ? hover : null;
      const playing = sim.getMatchResult() === null;
      if (fling.moving && pointers.points.size === 0) {
        // Coast after a flick; stop along an axis the moment the map's edge is reached.
        const v = cssViewport();
        const before = navigation.camera(v);
        const move = fling.step(Math.min(delta, 0.05));
        const middle = { x: v.width / 2, y: v.height / 2 };
        navigation.transform(v, middle, { x: middle.x + move.x, y: middle.y + move.y });
        const after = navigation.camera(v);
        if (Math.abs(after.offsetX - before.offsetX) < 0.01) fling.stopAxis('x');
        if (Math.abs(after.offsetY - before.offsetY) < 0.01) fling.stopAxis('y');
      }
      if (edgePointer && !pointers.navigating && panFinger === null) {
        const v = cssViewport();
        const velocity = edgePanVelocity({ ...edgePointer, viewport: v, dragging: dragPointer !== null, pannable: navigation.pannable(v) });
        if (velocity.x !== 0 || velocity.y !== 0) navigation.pan(v, velocity, Math.min(delta, 0.05));
        if (dragPointer) {
          const aim = activePointerType === 'touch' ? { aim: screenToWorld(navigation.camera(v), aimOf(dragPointer)) } : {};
          gesture.handle({ phase: 'move', pos: screenToWorld(navigation.camera(v), dragPointer), ...aim, time: nowMs / 1000 });
        }
      }
      const pixelRatio = canvas.width / (canvas.clientWidth || 1);
      // Shake moves only what is drawn; `camera()` (used to read the pointer) never shakes,
      // so a drag lands where the finger is even mid-shake.
      const shake = effects.shakeOffset(nowMs / 1000);
      const steady = camera();
      const cam = shakeCamera(steady, touchScreen ? null : viewport, { x: shake.x * pixelRatio, y: shake.y * pixelRatio });
      // Recompute the local player's vision from the current dots, owned points and regions, and lookouts in use,
      // then draw the frame with unseen enemies culled and the fog overlay above the world.
      fog.update(sim.dots, sightPoints(), sim.regions);
      const happened = effects.observe(sim, nowMs / 1000, { canSee: (dot) => fog.shouldRender(dot) });
      for (const change of villageNews.observe(sim.villages, nowMs / 1000)) hud.showNotice(change.text, change.tone, teamColor(change.side));
      audio.observe(happened);
      audio.play(sound.frame(happened, nowMs / 1000));
      if (endSting.length) { audio.play(endSting); endSting = []; }
      renderFrame(surface, sim, cam, viewport, fog, fieldArt, (at) => groundLayer(sim, at, steady), (at) => effects.drawStains(surface, at), pixelRatio, params.presentationId);
      // On a hidden map nothing on unscouted ground (art, patches, objectives) may show, even at the fog's soft rim.
      if (fog.dark) unseenMask.draw(ctx!, fog, cam, false);
      renderFog(fogSurface, fog, sim.capturePoints, cam, landmarks());
      if (onMatchDrawn) {
        const drawn = onMatchDrawn;
        onMatchDrawn = null;
        const fit = navigation.camera(cssViewport());
        const box = canvas.getBoundingClientRect();
        drawn({ x: box.left + fit.offsetX, y: box.top + fit.offsetY, width: navigation.world.width * fit.scale, height: navigation.world.height * fit.scale }, navigation.zoom);
      }
      overlayCtx!.clearRect(0, 0, overlay.width, overlay.height);
      // Delivery goals, lookout eyes, payloads and flags are public overlays.
      // Notices and countdown bars stay clear of the dialogue box while someone speaks.
      const spoken = dialogueBox?.shownRect() ?? null;
      const canvasRect = canvas.getBoundingClientRect();
      const keepClear = spoken === null ? [] : [{ x: (spoken.left - canvasRect.left) * pixelRatio, y: (spoken.top - canvasRect.top) * pixelRatio, width: spoken.width * pixelRatio, height: spoken.height * pixelRatio }];
      const drawRegions = () => renderRegions(overlaySurface, sim.regions, cam, fog.activeVantages, new Set(sim.flags.map(flag => flag.goalRegionId)), { keepClear });
      // On a hidden map the sites drawn above the fog (ground patches, goals, the cart and its
      // track, flags, owner badges) go down first and are cut away wherever the viewer's side
      // has not scouted, so each shows only as far as it has been seen.
      const sitesFirst = fog.dark;
      if (sitesFirst) {
        drawRegions();
        renderPayloads(overlaySurface, sim.payloads, cam, pixelRatio);
        renderFlags(overlaySurface, sim.flags, cam);
        renderCaptureOwners(overlaySurface, sim.capturePoints, cam);
        unseenMask.draw(overlayCtx!, fog, cam, true);
        // A village that has changed hands is known to both sides: its marker shows over the fog.
        renderVillagesAboveFog(overlaySurface, sim.villages, cam, fog, pixelRatio);
      }
      renderFlankArcs(overlaySurface, sim.dots, cam, fog, pixelRatio);
      effects.drawOver(overlaySurface, cam, sim.dots, nowMs / 1000, pixelRatio);
      renderVillageFlashes(overlaySurface, villageNews, cam, nowMs / 1000, pixelRatio, reducedMotion);
      // Alerts count as in view only on the open battlefield, below the HUD's top bar.
      const fieldTop = Math.max(0, hud.fieldTop() - canvas.getBoundingClientRect().top) * pixelRatio;
      effects.drawAlerts(overlaySurface, cam, { x: 0, y: fieldTop, width: viewport.width, height: viewport.height - fieldTop }, sim.dots, nowMs / 1000, pixelRatio);
      if (!sitesFirst) drawRegions();
      const focus = dialogue?.focus() ?? null;
      const ring = focus === null || !playing ? null : focusRing(focus, sim);
      if (ring !== null) renderFocusRing(overlaySurface, ring, cam, nowMs / 1000, pixelRatio);
      if (playing) renderMapCounters(overlaySurface, mapCounters.flatMap(c => { const at = focusRing(c.at, sim); return at === null ? [] : [{ ...c, ring: at }]; }), cam, pixelRatio);
      renderBombardments(overlaySurface, sim.getBombardments(), sim.regions, cam, sim.getElapsed());
      renderSightRings(overlaySurface, sim.dots, sightRings ?? [], cam, fog);
      renderShieldRings(overlaySurface, sim.dots, cam, fog);
      if (!sitesFirst) {
        renderPayloads(overlaySurface, sim.payloads, cam, pixelRatio);
        renderFlags(overlaySurface, sim.flags, cam);
      }
      // Only the local player's own dots show their routes — the opponent's
      // movement orders stay hidden.
      renderRoutes(
        overlaySurface,
        sim.dots.filter((d) => d.side === localTeam),
        cam,
      );
      const preview = gesture.previewForFrame(nowMs / 1000);
      const grabbed = grabbedCount(preview);
      const dragging = preview.path.length > 0;
      // Our own units that take no orders carry a padlock (when big enough to read).
      renderLockBadges(overlaySurface, unorderableUnits(sim.dots, localTeam), cam);
      if (params.aiIntents !== undefined && playing) renderAiIntents(overlaySurface, params.aiIntents(), sim.dots, cam, fog, pixelRatio);
      // An empty drag draws no route, only the refusal ring: nothing is going anywhere.
      const nowS = nowMs / 1000;
      // A committed route smudges out where it was drawn, under the drop mark.
      const echo = dropMark === null ? null : dropEcho(nowS - dropMark.t, reducedMotion);
      if (dropMark !== null && echo !== null) renderPath(overlaySurface, { active: true, kind: dropMark.kind, path: dropMark.path, ...(dropMark.from ? { from: dropMark.from } : {}), seed: dropMark.seed, fade: echo.alpha * 0.6 }, cam, pixelRatio);
      if (preview.active && preview.center !== null && ringShownAt === null) ringShownAt = nowS;
      if (!dragging || grabbed > 0) renderPath(overlaySurface, { ...preview, seed: gestureSeed }, cam, pixelRatio);
      else {
        const locked = pressedLocked() ?? (preview.center ? lockedInRing(preview.center, preview.radius)[0] : undefined);
        renderRefusal(overlaySurface, locked
          ? { kind: 'locked', center: locked.pos, radius: locked.radius + 1, age: 0 }
          : { kind: 'empty', center: preview.center!, radius: preview.radius || press.reach, age: 0 }, cam);
      }
      if (refusal) {
        renderRefusal(overlaySurface, { ...refusal, age: nowMs / 1000 - refusal.at }, cam);
        if (nowMs / 1000 - refusal.at > 1) refusal = null;
      }
      const selectedUnit = preview.unitId !== undefined ? sim.dots.find(dot => dot.id === preview.unitId && dot.hp > 0) : undefined;
      // A ring's dots and the rest of the company they stand in: where a hold splits a block.
      const loopsOnly = preview.nearest !== undefined || preview.fixed === true;
      const company = !loopsOnly && preview.kind === 'radius' && preview.ids !== undefined && preview.ids.length > 0 ? pressGrab().company(companyOf(sim.dots, localTeam, preview.ids), preview.ids) : null;
      const members = loopsOnly ? (() => {
        const taken = new Set(preview.ids);
        return { taken: sim.dots.filter(dot => taken.has(dot.id) && grabbable(dot, localTeam)).map(dot => dot.pos), rest: [] };
      })() : company !== null ? (() => {
        const taken = new Set(preview.ids);
        const all = new Set(company.ids);
        const inCompany = sim.dots.filter(dot => all.has(dot.id) && grabbable(dot, localTeam));
        return { taken: inCompany.filter(dot => taken.has(dot.id)).map(dot => dot.pos), rest: inCompany.filter(dot => !taken.has(dot.id)).map(dot => dot.pos) };
      })() : undefined;
      const ringDrawn = drawnFraction(ringShownAt === null ? 0 : nowS - ringShownAt, reducedMotion);
      if (!dragging || grabbed > 0) renderSelection(overlaySurface, selectedUnit ? { ...preview, center: selectedUnit.pos, seed: gestureSeed, drawn: ringDrawn } : { ...preview, members, seed: gestureSeed, drawn: ringDrawn, loopsOnly }, cam, pixelRatio);
      // Owner badges sit above the arenas.
      if (!sitesFirst) renderCaptureOwners(overlaySurface, sim.capturePoints, cam);
      const status = sim.getMatchStatus();
      for (const d of sim.dots) if (d.side === localTeam) fielded.add(d.id);
      overlayCtx!.save();
      overlayCtx!.scale(pixelRatio, pixelRatio);
      const barrier = sim.setupBarrier;
      if (barrier) renderBarrier(overlaySurface, barrier, navigation.camera(cssViewport()), cssViewport(), reducedMotion);
      const delivery = sim.automaticDelivery;
      if (delivery && delivery.round !== deliveryRound) {
        deliveryRound = delivery.round;
        deliveredAt = nowMs;
      }
      const delivering = delivery !== null && nowMs - deliveredAt < 1150;
      if (delivering) renderDelivery(overlaySurface, delivery.side, cssViewport(), nowMs - deliveredAt, reducedMotion);
      if (thumb !== null && lastPointer !== null) thumb = { finger: lastPointer, active: aimOf(lastPointer) };
      if (thumb !== null && grabbed > 0) {
        if (pinShownAt === null) pinShownAt = nowS;
        drawDropPin(thumb, drawnFraction(nowS - pinShownAt, reducedMotion));
      } else pinShownAt = null;
      if (dropMark !== null) {
        if (echo === null) dropMark = null;
        else drawDropMark(worldToScreen(navigation.camera(cssViewport()), dropMark.at), echo, dropMark.count, dropMark.seed + 60, drawnFraction(nowS - dropMark.t, reducedMotion));
      }
      hud.setIdle(canSelectIdle(), preview.fixed ? grabbed : nowS < emptyIdleUntil ? 0 : null);
      if (preview.fixed && !preview.center) {
        shownSelection = { label: String(grabbed), grabbed };
        if (grabbed === 0) gesture.cancel();
      }
      if (preview.active && preview.center) {
        const anchor = thumb?.active ?? lastPointer ?? worldToScreen(navigation.camera(cssViewport()), preview.center);
        const lockedHere = grabbed === 0 && (pressedLocked() !== undefined || lockedInRing(preview.center, preview.radius).length > 0);
        const { count, hint } = selectionLabel({ grabbed, company: company?.ids.length ?? null, dragging, locked: lockedHere });
        shownSelection = { label: hint === null ? count : `${count} · ${hint}`, grabbed, ...(preview.nearest ? { nearest: { count: preview.nearest.count, total: preview.nearest.total } } : {}) };
        if (preview.nearest !== undefined && !dragging && members !== undefined) drawGrabPointer(worldToScreen(navigation.camera(cssViewport()), preview.center), members.taken, ringDrawn);
        drawSelectionLabel(count, hint, grabbed > 0, anchor, preview.nearest !== undefined && !dragging ? preview.nearest : null);
      }
      overlayCtx!.restore();
      if (thumb !== null && playing) drawLoupe(thumb, pixelRatio);
      if (dialogueBox) {
        const speech = dialogue!.view(nowMs / 1000);
        dialogueBox.update(speech);
        audio.dialogue(speech !== null);
      }
      const hudModel = hudViewModel({
          timeRemaining: status.assault ? (status.timers[0]?.remainingTicks ?? 0) / 60 : timeLimit - sim.getElapsed(),
          timers: status.timers,
          // Structured attack/defend state; the model turns it into a compact objective
          // readout (role, round pips, target) instead of one concatenated sentence.
          assault: status.assault
            ? {
                round: status.assault.round,
                totalRounds: 2,
                attacker: status.assault.attacker,
                setup: status.assault.setupTicks > 0 && !barrier,
                results: status.assault.results,
                targetProgress: status.assault.results[0]?.progress ?? null,
                targetGoal: sim.payloads[0]?.progressTicks ?? null,
              }
            : undefined,
          // One per-side status cell per side, from the sim's read-only match status
          // (control score / flag captures) plus each side's reinforcement pool.
          sides: hudSidesFromStatus(
            status,
            sim.getSides().map((s) => ({ side: s, pool: sim.getPool(s) })),
          ),
          localTeam,
          mission: status.objective,
          outcomes,
          ...params.rules,
          armed: params.rules?.armed ?? ((id) => sim.isTriggerArmed(id)),
          points: hudPoints(sim.capturePoints, sim.dots, sim.getSides(), (dot) => fog.shouldRender(dot)),
          scoring: status.scoring,
          result: delivering ? null : sim.getMatchResult(),
          disconnected: isDisconnected(),
          // The clock has run out but the match runs on (a mode's overtime grace).
          overtime: status.overtime,
          // A result must never strand the player on the battlefield.
          showMenuButton: onQuit !== undefined,
          // The result actions arm after a short input-lock so a stray tap at the
          // buzzer can't dismiss the result.
          showResultButtons: resolved && nowMs - resolvedAtMs >= RESULT_BUTTON_DELAY_MS,
          // Solo Retry uses the HUD action; online consent is mounted separately.
          showPlayAgain: onRestart !== undefined,
          stats: {
            seconds: sim.getElapsed(),
            lost: sim.getLostCount(localTeam),
            killed: sim.getSides().reduce((n, s) => (s === localTeam ? n : n + sim.getLostCount(s)), 0),
            force: fielded.size,
          },
          campaign: params.campaign,
          nextMission: params.onNext !== undefined,
          exitTo: params.exitTo,
        });
      // Drawn on the map from the next frame on: there is no objective strip.
      mapCounters = hudModel.mapCounters;
      hud.update(hudModel, delta);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return stop;
}

/**
 * The `?solo` deep-link entry: start the shipped linear control-point match solo.
 * Routes through the shared setup builder like every other mode, so linear-cp resolves
 * victory through its own snapshotted ruleset + front-metric buzzer hook (spec §1.6),
 * not the sim's built-in path. The seed only chooses terrain; the match is
 * deterministic after construction.
 */
function startProcedural(params: URLSearchParams): void {
  const modeId = params.get('procedural') || 'linear-cp';
  const raw = params.get('seed');
  const seed = raw === null || raw === '' ? randomSeed() : parseSeed(raw);
  const difficulty = parseDifficulty(params.get('difficulty'));
  // `&map=<id>` plays that fixed map through the same route instead, to compare like with like.
  const fixed = params.get('map');
  const villageOption = parseVillageOption(params);
  const count = villageOption === 'off' ? 0 : parseVillageCountParam(params) ?? villagesChoice;
  const result = fixed
    ? fixedMatchDefinition(modeId, seed, difficulty, fixed, reinforcementsChoice, undefined, count)
    : proceduralMatchDefinition(modeId, seed, difficulty, reinforcementsChoice, villageOption, undefined, count, parseMapSize(params.get('size')));
  if (!result.ok) {
    console.warn(`procedural setup failed for '${modeId}': ${result.reason}`);
    runMenu();
    return;
  }
  console.info(`procedural ${modeId} seed ${seed}`);
  // `&reveal` plays the map known (soft fog), for map review.
  if (params.has('reveal')) result.def.fog = 'known';
  launchSolo(result.def, difficulty);
}

function startSolo(seed: number, difficulty: Difficulty): void {
  startSoloMode('linear-cp', seed, difficulty);
}


/**
 * Mint any solo mode (linear-cp / koth / domination / attack-defend / escort / ctf)
 * through the shared setup builder and run it solo, wiring the mode's objective list into
 * the AI so the backfilled opponent actually plays that mode. The map + ruleset (and, for
 * linear-cp, the front-metric buzzer hook via `createMatchSimulation`) are snapshotted
 * into the definition, so this is the same `MatchDefinition` any launch route would
 * build. Every mode is fed a map from its authored rotation. Falls back to the menu if the mode/map cannot be built
 * (the builder returns a reason rather than crashing).
 */
function startSoloMode(modeId: SoloModeId, seed: number, difficulty: Difficulty, theme?: Theme): void {
  const result = soloMatchDefinition(modeId, seed, difficulty, undefined, theme ?? 'freight-yard');
  if (!result.ok) {
    // The point modes generate a valid map at 1v1 and the escort/ctf authored maps are
    // bundled, so this is defensive only; surface the reason (not a silent dead button)
    // and fall back to the menu if a regression ever trips it.
    console.warn(`solo setup failed for '${modeId}': ${result.reason}`);
    runMenu();
    return;
  }
  launchSolo(result.def, difficulty);
}

/**
 * Run a single-player match to the screen: the human plays side A, a deterministic
 * `AiController` plays side B, and a `SinglePlayerDriver` ties them into one local
 * lockstep loop — no server, no socket. `difficulty` picks which tactics the AI is
 * allowed to use (spec §9). The AI plans over the mode's objectives when available
 * and falls back to the lane brain otherwise.
 * `onExit` is where the in-match MENU button returns after quitting
 * — the main menu by default, the generation playground or the campaign screen when
 * launched from them. `onEnd` hears each result once, the frame the match resolves.
 * The result screen's Retry relaunches the same match at once, unless `onRetry` says
 * where it goes instead (a campaign mission's own briefing).
 */
function launchSolo(
  def: MatchDefinition,
  difficulty: Difficulty,
  {
    onExit = runMenu, onEnd, onNext, onRetry, mission, quickStart,
  }: {
    onExit?: () => void;
    onEnd?: (result: MatchResult) => void;
    onNext?: () => void;
    onRetry?: () => void;
    mission?: string;
    quickStart?: boolean;
  } = {},
): void {
  const objectivesFor = objectivesForDef(def);
  const { sim, world } = createMatchSimulation(def);

  const log = createMatchLog('solo', def, 'A', difficulty, () => session.currentTick);
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: log.onTurnApplied,
    onTickAdvanced: (tick) => log.observe(sim, tick),
  });
  const controller = new AiController('B', { difficulty, objectivesFor, skirmish: def.modeId !== 'mission', onDecision: (trace) => log.decision('B', trace) });
  const driver = new SinglePlayerDriver(session, controller);
  const campaignSpeed = new CampaignSpeedController();
  campaignSpeed.start({ modeId: def.modeId, online: false });
  log.start();
  const finish = trackMatch(capture, def, { side: 'A', difficulty, mission, quickStart });

  runMatch({
    sim,
    world,
    localTeam: 'A',
    presentationId: def.map?.presentation?.id,
    timeLimit: def.tuning.timeLimit,
    outcomes: def.ruleset?.hud?.outcomes,
    rules: hudRules(def),
    sightRings: def.ruleset?.hud?.sightRings,
    campaign: def.modeId === 'mission',
    characters: def.modeId === 'mission',
    fogLandmarks: musterLandmarks(def),
    driver,
    campaignSpeed,
    pauseOnMenu: true,
    isDisconnected: () => false,
    onResolved: (result) => {
      log.close();
      finish(result, sim.getElapsed());
      onEnd?.(result);
    },
    onQuit: () => {
      log.close();
      onExit();
    },
    onRestart: () => {
      log.close();
      if (onRetry) onRetry();
      else launchSolo(def, difficulty, { onExit, onEnd, onNext, onRetry, mission });
    },
    onNext: onNext && (() => {
      log.close();
      onNext();
    }),
    exitTo: onNext ? 'map' : 'menu',
    // Easy telegraphs where each of its waves is heading, so a new player can read and answer it.
    aiIntents: difficulty === 'easy' ? () => controller.intents() : undefined,
  });
}

/**
 * Called once with where the next match draws its map on its first frame (CSS px), so a
 * table landing on that match (`table/reveal.ts`) can match it exactly before it fades.
 */
let onMatchDrawn: ((rect: { x: number; y: number; width: number; height: number }, zoom: number) => void) | null = null;

/**
 * Launch through `launch`, landing the table first when a screen hands one over
 * (`table/reveal.ts`): the match starts under the table once it has landed on the
 * drawing of the map, and reports its first frame so the table can match it and fade.
 */
function launchOnTable(landing: MatchLanding | undefined, bounds: { width: number; height: number } | undefined, launch: () => void): void {
  if (!landing || !bounds) {
    landing?.stage.dispose();
    landing?.leave();
    launch();
    return;
  }
  landOnMatch(landing, bounds, (drawn) => {
    onMatchDrawn = drawn;
    try {
      launch();
    } catch (error) {
      // A match that never draws must not hand its report to the next one.
      onMatchDrawn = null;
      throw error;
    }
  });
}

/** Mission `id`'s chart for the table, sharp at the landing on this screen: its own map, titled with its name and place. */
function missionChartFor(id: string): Chart | null {
  const scenario = getScenario(id);
  const index = OVERWORLD.findIndex((node) => node.id === id);
  if (!scenario || index < 0) return null;
  const node = OVERWORLD[index]!;
  const px = landingPx(missionChart(scenario.map.bounds).plan, scenario.map.bounds, 'mission');
  return paintChart(scenario.map, scenario.name, `Act ${node.act} · Mission ${index + 1} · ${node.place}`, px);
}

/**
 * Launch a campaign mission: the scenario's own map, forces, and rules, with the
 * player on side A against the AI at `difficulty`. An unknown id falls back to
 * `onExit`, which is also where quitting the mission goes. `onNext` and `onRetry` are
 * the result screen's Next mission and Retry (see `launchSolo`).
 */
function startScenario(
  id: string,
  difficulty: Difficulty,
  onExit: () => void = runMenu,
  onEnd?: (result: MatchResult) => void,
  onNext?: () => void,
  onRetry?: () => void,
  landing?: MatchLanding,
): void {
  const scenario = getScenario(id);
  if (scenario === undefined) {
    console.warn(`unknown scenario '${id}'`);
    landing?.stage.dispose();
    landing?.leave();
    onExit();
    return;
  }
  const def = scenarioMatchDefinition(scenario, randomSeed(), difficulty);
  launchOnTable(landing, def.map?.bounds, () => launchSolo(def, difficulty, { onExit, onEnd, onNext, onRetry, mission: scenario.id }));
}

/** Whether the split hint has been shown in this browser (storage blocked: not yet). */
function readSplitHintSeen(): boolean {
  try { return localStorage.getItem(SPLIT_HINT_KEY) === '1'; } catch { return false; }
}

function loadCampaignProgress(): CampaignProgress {
  try { return parseCampaignProgress(localStorage.getItem(CAMPAIGN_STORAGE_KEY)); }
  catch { return parseCampaignProgress(null); }
}

/**
 * The campaign screen (`?campaign`, or Campaign in the menu). A mission started from it
 * records a win in the saved progress the moment it resolves, and quitting the mission
 * comes back here.
 * It opens on the saved difficulty, or on Easy for a first campaign; starting a mission
 * saves the difficulty it was started on.
 */
function runCampaign(selected?: string, stage?: TableStage): void {
  const progress = loadCampaignProgress();
  const difficulty = campaignDifficulty(currentSetup(), progress);
  if (selected === undefined && campaignEntry(progress, readIntroSeen()) === 'intro') {
    runIntro(stage);
    return;
  }
  showCampaign({
    ...(selected === undefined ? {} : { selected }),
    // A table handed over is already on its way to the campaign framing (the menu's flight, the intro's pull-back).
    ...(stage ? { stage } : {}),
    progress,
    missions: listScenarios(),
    difficulty,
    onDifficulty: chooseMenuDifficulty,
    onStart: (id, landing) => {
      if (!difficultyChosen) chooseMenuDifficulty(difficulty);
      playCampaignMission(id, landing);
    },
    chart: missionChartFor,
    onBack: (live) => runMenu(live),
    onPrologue: (live) => runIntro(live),
  });
}

function readIntroSeen(): boolean {
  try { return parseIntroSeen(localStorage.getItem(INTRO_SEEN_KEY)); } catch { return false; }
}

/**
 * The campaign intro (`table/intro-dom.ts`): the setting told over the table map, ending
 * on the Hunt's briefing. Begin starts the Hunt exactly as the campaign map would; the
 * map button (or Esc after the end) opens the campaign map. Seen once it ends or is skipped.
 */
function runIntro(stage?: TableStage): void {
  const progress = loadCampaignProgress();
  const hunt = getScenario('hunt')!;
  void import('./table/intro-dom').then(({ showCampaignIntro }) => showCampaignIntro({
    ...(stage === undefined ? {} : { stage }),
    frontX: frontLineX(progress),
    hunt: { name: hunt.name, briefing: hunt.briefing },
    difficulty: campaignDifficulty(currentSetup(), progress),
    sound: (kind) => audio.play([{ kind, gain: kind === 'tap' ? 0.5 : 1, pitch: 1 }]),
    onSeen: () => { try { localStorage.setItem(INTRO_SEEN_KEY, '1'); } catch { /* Storage is optional. */ } },
    onBegin: (difficulty, landing) => {
      chooseMenuDifficulty(difficulty);
      playCampaignMission('hunt', landing);
    },
    chart: () => missionChartFor('hunt'),
    onMap: (live) => runCampaign(undefined, live),
  }));
}

/**
 * Play mission `id` from the campaign: a win is saved the moment it resolves, quitting
 * comes back to the campaign map, and the result screen's Retry and Next open the map on
 * this mission and on the one after it, so a briefing is read before every start.
 */
function playCampaignMission(id: string, landing?: MatchLanding): void {
  const routes = campaignMissionRoutes(id, (selected) => runCampaign(selected));
  startScenario(id, menuSelection.difficulty, routes.onExit, (result) => {
    if (result.winner !== PLAYER_SIDE) return;
    try {
      localStorage.setItem(CAMPAIGN_STORAGE_KEY, serializeCampaignProgress(recordVictory(loadCampaignProgress(), id)));
    } catch { /* Storage is optional. */ }
  }, routes.onNext, routes.onRetry, landing);
}

/**
 * The `?scenario=<id>` link: the campaign map opened on that mission's briefing (a
 * `?difficulty=` becomes the selected difficulty), or, with `briefing=skip`, the mission
 * at once. An unknown id falls back to the menu.
 */
function startScenarioLink(entry: ScenarioEntry, difficultyParam: string | null): void {
  const difficulty = parseDifficulty(difficultyParam);
  if (!entry.briefing) {
    startScenario(entry.id, difficulty);
    return;
  }
  if (getScenario(entry.id) === undefined) {
    console.warn(`unknown scenario '${entry.id}'`);
    runMenu();
    return;
  }
  if (difficultyParam !== null) chooseMenuDifficulty(difficulty);
  runCampaign(entry.id);
}

/** Whether a `/game` rooms server backs this build; a static build (`VITE_ONLINE=false`) has none. */
const ONLINE_PLAY = onlinePlayAvailable(import.meta.env.VITE_ONLINE);

/** What the online entry does: open a fresh room as host, or join one by code. */
type OnlineIntent = { mode: 'create'; reinforcements: ReinforcementChoice; setup: RoomSetup } | { mode: 'join'; code: string };

/**
 * Run the online 1v1 through a private room. As **host** (`{mode:'create'}`) the
 * client asks the server to open a room, shows the minted code and a share control
 * while it waits for an opponent, and — once one joins — a START button that begins
 * the match. As **joiner** (`{mode:'join', code}`, reached from a shared `?room=`
 * link) it asks to join that code and waits for the host to start. Either way, when
 * the `start` handshake arrives it builds the shared simulation and runs a
 * `NetClient` over the socket against the remote peer.
 */
function startOnline(intent: OnlineIntent): void {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const storageKey = 'dots-online-session-v1';
  let roomCode: string | null = intent.mode === 'join' ? intent.code.toUpperCase() : null;
  let token = crypto.randomUUID() as string;
  let resuming = false;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as { code?: string; token?: string; started?: boolean } | null;
    if (intent.mode === 'join' && saved?.code === roomCode && typeof saved.token === 'string') {
      token = saved.token;
      resuming = saved.started === true;
    }
  } catch { /* Reload credentials are optional when browser storage is unavailable. */ }

  let socket: WebSocket;
  let transport: SocketTransport;
  let matchStarted = false;
  let finish: ReturnType<typeof trackMatch> | undefined;
  let leftLobby = false;
  let paused = resuming;
  let stopMatch: (() => void) | null = null;
  let closeLog: (() => void) | null = null;
  let hasResult: () => boolean = () => false;
  let recoveryEpoch = 0;
  let generation: number | null = null;
  let launchRecovered: (() => void) | null = null;
  let deadline: number | null = null;
  let reconnecting = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  let view: LobbyView = { screen: 'connecting' };
  let currentMatchId: number | undefined;
  let localParticipant = '';
  let rematchVotes: string[] = [];
  let rematchControls: HTMLElement | null = null;
  let rematchButton: HTMLButtonElement | null = null;
  let rematchStatus: HTMLElement | null = null;
  let roomEnded = false;

  const lobby = document.createElement('section');
  lobby.className = 'online-lobby';
  lobby.setAttribute('aria-label', 'Multiplayer room');
  lobby.innerHTML = `<div class="online-lobby-card">
    <h1></h1>
    <label class="room-label" hidden>Room code<input aria-label="Room code" readonly spellcheck="false"></label>
    <p class="lobby-status" role="status"></p>
    <p class="lobby-reinforcements" hidden></p>
    <p class="lobby-map" hidden></p>
    <div class="lobby-actions">
      <button class="lobby-start" type="button" hidden>Start match</button>
      <button class="lobby-share" type="button" hidden>Copy link</button>
    </div>
    <p class="share-status" role="status" aria-atomic="true"></p>
    <input class="room-link" aria-label="Room link" readonly hidden>
  </div>`;
  const codeInput = lobby.querySelector<HTMLInputElement>('[aria-label="Room code"]')!;
  const startButton = lobby.querySelector<HTMLButtonElement>('.lobby-start')!;
  const shareButton = lobby.querySelector<HTMLButtonElement>('.lobby-share')!;
  const shareStatus = lobby.querySelector<HTMLElement>('.share-status')!;
  codeInput.onclick = () => codeInput.select();
  startButton.onclick = () => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ kind: 'begin' })); };
  shareButton.onclick = async () => {
    if (roomCode === null) return;
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(roomCode)}`;
    try {
      await navigator.clipboard.writeText(url);
      if (leftLobby) return;
      shareButton.textContent = 'Link copied';
      shareStatus.textContent = 'Send the link to your friend.';
    } catch {
      if (leftLobby) return;
      const link = lobby.querySelector<HTMLInputElement>('.room-link')!;
      link.value = url; link.hidden = false; link.focus(); link.select();
      shareStatus.textContent = 'Copy the link below or send the room code.';
    }
  };
  updateLobby();
  document.body.append(lobby);
  function updateLobby(): void {
    const host = view.screen === 'hosting' || view.screen === 'ready';
    lobby.querySelector<HTMLElement>('.room-label')!.hidden = !host;
    const copy = lobbyCopy(view);
    lobby.querySelector('h1')!.textContent = host ? 'Your room' : copy.title;
    if (view.screen === 'hosting' || view.screen === 'ready') codeInput.value = view.code;
    lobby.querySelector('.lobby-status')!.textContent = copy.subtitle;
    startButton.hidden = view.screen !== 'ready'; shareButton.hidden = !host;
  }
  /** The room's reinforcements, as the host chose them, on both players' lobby cards. */
  function showRoomReinforcements(value: unknown): void {
    const choice = parseReinforcementChoice(value);
    const line = lobby.querySelector<HTMLElement>('.lobby-reinforcements')!;
    line.hidden = choice === null;
    if (choice !== null) line.textContent = roomReinforcementsText(choice);
  }
  /** The room's mode, map, fog and villages, as the host chose them, on both players' lobby cards. */
  function showRoomSetup(value: { modeId?: unknown; map?: unknown; fog?: unknown; villages?: unknown }): void {
    const line = lobby.querySelector<HTMLElement>('.lobby-map')!;
    line.hidden = false;
    const setup = parseRoomSetup(value);
    line.textContent = MODE_NAMES[setup.modeId ?? 'linear-cp'] + ' · ' + roomSetupText(setup);
  }
  function updateRematch(): void {
    if (rematchButton === null || rematchStatus === null) return;
    const voted = rematchVotes.includes(localParticipant);
    rematchButton.disabled = voted || socket.readyState !== WebSocket.OPEN || roomEnded || deadline !== null;
    rematchButton.textContent = voted ? 'Rematch requested' : 'Rematch';
    rematchStatus.textContent = roomEnded ? 'This room has closed. Create a new one.'
      : deadline !== null ? 'Reconnecting…'
      : voted ? 'Waiting for your opponent…'
      : rematchVotes.length > 0 ? 'Your opponent wants a rematch.'
      : 'Both players must choose Rematch.';
  }

  const back = document.createElement('button');
  back.className = 'lobby-back';
  back.textContent = '← Back to menu';
  back.onclick = () => { dispose(); runMenu(); };
  document.body.append(back);
  back.focus();

  const wait = document.createElement('div');
  wait.className = 'online-wait';
  wait.setAttribute('role', 'status');
  Object.assign(wait.style, {
    position: 'fixed', inset: '35% 10% auto', zIndex: '100', padding: '24px',
    textAlign: 'center', color: '#eee8d9', background: '#252a28', border: '1px solid currentColor',
    font: '20px system-ui', pointerEvents: 'none',
  });
  wait.hidden = true;
  document.body.append(wait);
  function updateCountdown(remainingMs: number): void {
    const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
    wait.textContent = reconnecting ? `Reconnecting… ${seconds} s left` : `Your opponent has ${seconds} s to reconnect.`;
  }
  const countdown = setInterval(() => {
    if (wait.hidden || deadline === null) return;
    if (performance.now() >= deadline && reconnecting) { endOnline('connection-lost'); return; }
    updateCountdown(deadline - performance.now());
  }, 100);

  function saveIdentity(): void {
    try { sessionStorage.setItem(storageKey, JSON.stringify({ code: roomCode, token, started: matchStarted })); }
    catch { /* Play remains available without reload persistence. */ }
  }
  function forgetIdentity(): void {
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
  }
  function showWaiting(player: 'self' | 'opponent', remainingMs: number): void {
    paused = true;
    deadline = performance.now() + remainingMs;
    reconnecting = player === 'self';
    wait.hidden = false;
    updateRematch();
    updateCountdown(remainingMs);
  }
  function dispose(): void {
    leftLobby = true;
    recoveryEpoch += 1;
    if (retry !== null) clearTimeout(retry);
    clearInterval(countdown);
    back.remove(); lobby.remove(); rematchControls?.remove(); wait.remove(); stopMatch?.(); closeLog?.(); forgetIdentity();
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ kind: 'leave' }));
    socket.close();
  }
  function endOnline(reason: DisconnectReason | 'room-unavailable' | 'history-limit'): void {
    if (leftLobby) return;
    dispose();
    const notice = onlineEndNotice(reason);
    const dialog = document.createElement('dialog');
    dialog.className = 'online-end';
    const title = document.createElement('h2'); title.textContent = notice.title;
    const detail = document.createElement('p'); detail.textContent = notice.detail;
    const menu = document.createElement('button'); menu.textContent = 'Back to menu';
    const leave = () => {
      dialog.remove(); history.replaceState(null, '', location.pathname); runMenu();
    };
    menu.onclick = leave;
    dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    dialog.append(title, detail, menu); document.body.append(dialog); dialog.showModal();
  }

  function connect(): void {
    const active = new WebSocket(`${scheme}//${location.host}/game`);
    socket = active;
    // A browser WebSocket satisfies the DOM-free adapter port at this boundary.
    transport = new SocketTransport(active as unknown as WebSocketLike);
    active.addEventListener('open', () => {
      if (leftLobby || active !== socket) return;
      if (resuming && roomCode !== null) active.send(JSON.stringify({ kind: 'resume', code: roomCode, token, mapSizes: true }));
      else if (intent.mode === 'create') active.send(JSON.stringify({ kind: 'create', protocol: 3, token, reinforcements: intent.reinforcements, ...intent.setup }));
      else active.send(JSON.stringify({ kind: 'join', code: intent.code, protocol: 3, token, mapSizes: true }));
    });
    active.addEventListener('message', event => {
      if (leftLobby || active !== socket || typeof event.data !== 'string') return;
      let message: { kind?: string; code?: string; reason?: string; participantId?: string; deadline?: number; remainingMs?: number; generation?: number; reinforcements?: unknown; modeId?: unknown; map?: unknown; fog?: unknown; villages?: unknown };
      try { message = JSON.parse(event.data); } catch { return; }
      switch (message.kind) {
        case 'created':
          showRoomReinforcements(message.reinforcements);
          showRoomSetup(message);
          if (typeof message.code === 'string') {
            capture('online_room_created', {});
            roomCode = message.code; saveIdentity();
            history.replaceState(null, '', `${location.pathname}?room=${encodeURIComponent(roomCode)}`);
            view = { screen: 'hosting', code: roomCode };
          }
          return;
        case 'joined':
          capture('online_room_joined', {});
          showRoomReinforcements(message.reinforcements);
          showRoomSetup(message);
          saveIdentity();
          if (roomCode !== null) history.replaceState(null, '', `${location.pathname}?room=${encodeURIComponent(roomCode)}`);
          view = { screen: 'joining' }; return;
        case 'peer-joined': if (roomCode !== null) view = { screen: 'ready', code: roomCode }; return;
        case 'peer-left': if (roomCode !== null) view = { screen: 'hosting', code: roomCode }; return;
        case 'waiting':
          if (typeof message.deadline === 'number') {
            recoveryEpoch += 1;
            launchRecovered = null;
            showWaiting('opponent', message.remainingMs ?? 60_000);
          }
          return;
        case 'continued':
          if (message.generation !== generation) return;
          deadline = null; attempts = 0; wait.hidden = true; paused = false;
          launchRecovered?.(); launchRecovered = null;
          return;
        case 'rematch-state': {
          const state = JSON.parse(event.data) as { matchId: number; ready: string[] };
          if (state.matchId === currentMatchId && Array.isArray(state.ready)) { rematchVotes = state.ready; updateRematch(); }
          return;
        }
        case 'ended':
          if (hasResult()) { roomEnded = true; wait.hidden = true; forgetIdentity(); updateRematch(); return; }
          endOnline(message.reason === 'history-limit' ? 'history-limit' : 'peer-left'); return;
        case 'error':
          if (resuming || message.reason === 'not-found' || message.reason === 'resume-denied') {
            endOnline('room-unavailable'); return;
          }
          view = { screen: 'error', reason: message.reason === 'full' ? 'full' : 'started' };
          return;
        case 'start': startMatch(JSON.parse(event.data) as StartMessage); return;
      }
    });
    active.addEventListener('close', () => {
      if (leftLobby || active !== socket) return;
      if (hasResult() && transport.disconnectReason() !== 'connection-lost') { roomEnded = true; wait.hidden = true; forgetIdentity(); updateRematch(); return; }
      const reason = transport.disconnectReason();
      if (reason === 'server-restart' || reason === 'peer-left' || reason === 'connection-replaced') { endOnline(reason); return; }
      if ((!matchStarted && !resuming) || roomCode === null) { endOnline('connection-lost'); return; }
      recoveryEpoch += 1;
      launchRecovered = null;
      resuming = true;
      showWaiting('self', deadline === null ? 60_000 : Math.max(0, deadline - performance.now()));
      if (performance.now() >= deadline!) { endOnline('connection-lost'); return; }
      const delay = Math.min(3000, 250 * 2 ** Math.min(attempts++, 4)) + Math.random() * 200;
      retry = setTimeout(connect, delay);
    });
  }

  function lobbyFrame(): void {
    if (matchStarted || leftLobby) return;
    updateLobby();
    requestAnimationFrame(lobbyFrame);
  }
  requestAnimationFrame(lobbyFrame);

  function startMatch(start: StartMessage): void {
    matchStarted = true;
    resuming = true;
    saveIdentity();
    back.remove(); lobby.remove();
    stopMatch?.(); closeLog?.(); rematchControls?.remove();
    transport.receive();
    currentMatchId = start.matchId; localParticipant = start.participantId; rematchVotes = []; roomEnded = false;
    const epoch = ++recoveryEpoch;
    const activeTransport = transport;
    const def = start.def;
    const { sim, world } = createMatchSimulation(def);
    const localSide = def.participants.find(p => p.id === start.participantId)!.side;
    const log = createMatchLog('online', def, localSide, null, () => session.currentTick);
    const session = new LockstepSession({
      localPlayer: start.participantId, inputDelay: start.inputDelay,
      requireConfirmation: start.confirmation,
      players: def.participants.map(p => p.id),
      onTurnApplied: log.onTurnApplied, onTickAdvanced: tick => log.observe(sim, tick),
    });
    closeLog = () => log.close();
    hasResult = () => sim.getMatchResult() !== null;
    const client = new NetClient(session, activeTransport, { inputDelay: () => activeTransport.inputDelayFor(FIXED_DT) });
    log.start();
    const launch = () => {
      if (leftLobby || epoch !== recoveryEpoch) return;
      const resumed = start.resume !== undefined;
      if (!resumed || (!finish && !hasResult())) {
        finish = trackMatch(capture, def, { side: localSide, resumed });
      }
      activeTransport.startLatencyMeasurement();
      stopMatch = runMatch({
        sim, world, localTeam: localSide, timeLimit: def.tuning.timeLimit, presentationId: def.map?.presentation?.id,
        outcomes: def.ruleset?.hud?.outcomes, rules: onlineHudRules(def), sightRings: def.ruleset?.hud?.sightRings,
        campaign: false,
        pauseOnMenu: false,
        characters: def.modeId === 'mission',
        driver: {
          queueOrder: order => { if (!paused) client.queueOrder(order); },
          runFrame: (state, dt, ticks) => paused ? 0 : client.runFrame(state, dt, ticks),
        },
        isDisconnected: () => false, onResolved: (result) => {
          paused = true; log.close();
          finish?.(result, sim.getElapsed());
          if (currentMatchId !== undefined && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ kind: 'match-finished', matchId: currentMatchId, result: { ...result, tick: session.currentTick } }));
          if (rematchControls !== null) rematchControls.hidden = false;
          updateRematch();
        },
        onQuit: () => { dispose(); history.replaceState(null, '', location.pathname); runMenu(); },
      });
      if (currentMatchId !== undefined) {
        rematchControls = document.createElement('div');
        rematchControls.className = 'online-rematch'; rematchControls.hidden = true;
        rematchButton = document.createElement('button');
        rematchButton.type = 'button'; rematchButton.className = 'hud-btn'; rematchButton.textContent = 'Rematch';
        rematchStatus = document.createElement('p'); rematchStatus.setAttribute('role', 'status');
        rematchButton.onclick = () => {
          if (socket.readyState !== WebSocket.OPEN || roomEnded || deadline !== null) return;
          socket.send(JSON.stringify({ kind: 'rematch', matchId: currentMatchId }));
        };
        rematchControls.append(rematchButton, rematchStatus);
        document.querySelector('.hud-actions')!.append(rematchControls);
        updateRematch();
      }
    };
    if (start.resume === undefined) { paused = false; wait.hidden = true; launch(); return; }
    paused = true;
    generation = start.resume.generation;
    for (const turn of start.resume.turns) session.receiveTurn(turn);
    const target = start.resume.tick;
    wait.hidden = false;
    // Yield reconstruction between batches so a long match keeps the page responsive.
    function catchUp(): void {
      if (leftLobby || epoch !== recoveryEpoch) return;
      const until = Math.min(target, session.currentTick + 120);
      while (session.currentTick < until) {
        if (!session.advanceOne(sim, FIXED_DT)) { endOnline('connection-lost'); return; }
      }
      wait.textContent = `Restoring your match… ${Math.floor(session.currentTick / Math.max(1, target) * 100)}%`;
      if (session.currentTick < target) { requestAnimationFrame(catchUp); return; }
      launchRecovered = launch;
      wait.textContent = 'Your match is ready. Wait for your opponent.';
      socket.send(JSON.stringify({ kind: 'resume-ready', generation }));
    }
    requestAnimationFrame(catchUp);
  }
  if (resuming) showWaiting('self', 60_000);
  connect();
}

/**
 * The `?replay` entry (URL-only): fetch the dev log-sink's file list, draw a
 * tap-driven picker, and on a tap play that recorded match back through the normal
 * render loop with a {@link ReplayDriver}. `?replay&vs=<tier>` plays the recorded
 * side against a live AI at that tier instead of a faithful playback.
 */
function startReplay(vs: Difficulty | null): void {
  void fetch('/__log')
    .then((r) => r.json() as Promise<string[]>)
    .then((files) => runReplayPicker(files, vs))
    .catch(() => runReplayPicker([], vs));
}

/** Draw the replay picker each frame until a row is tapped, then play that log. */
function runReplayPicker(files: readonly string[], vs: Difficulty | null): void {
  let picked = false;
  function onTap(e: PointerEvent): void {
    if (picked) return;
    const rows = replayRows(files, { width: canvas.width, height: canvas.height });
    const file = hitTestReplayRows(rows, clientToCanvas(e.clientX, e.clientY));
    if (file === null) return;
    picked = true;
    canvas.removeEventListener('pointerdown', onTap);
    void fetch(`/__log/${encodeURIComponent(file)}`)
      .then((r) => r.text())
      .then((text) => runRecordedReplay(text, vs))
      .catch(() => runMenu());
  }
  canvas.addEventListener('pointerdown', onTap);
  function frame(): void {
    if (picked) return;
    if (canvas.width > 0 && canvas.height > 0) drawReplayPicker(files);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

/** Render the tap-driven replay file list. */
function drawReplayPicker(files: readonly string[]): void {
  const viewport = { width: canvas.width, height: canvas.height };
  surface.fillStyle = '#0b0f14';
  surface.fillRect(0, 0, viewport.width, viewport.height);
  surface.textAlign = 'center';
  surface.textBaseline = 'middle';
  surface.fillStyle = '#cfe3f5';
  surface.font = `${Math.round(viewport.height * 0.04)}px system-ui, sans-serif`;
  surface.fillText(files.length === 0 ? 'No replays yet.' : 'Choose a replay.', viewport.width / 2, viewport.height * 0.07);
  surface.font = `${Math.round(viewport.height * 0.028)}px system-ui, sans-serif`;
  for (const row of replayRows(files, viewport)) {
    surface.fillStyle = '#1c2733';
    surface.fillRect(row.x, row.y, row.width, row.height);
    surface.fillStyle = '#cfe3f5';
    surface.fillText(row.file, viewport.width / 2, row.y + row.height / 2);
  }
}

/** Build the recorded match and play it back (or vs a live AI) through the render loop. */
function runRecordedReplay(text: string, vs: Difficulty | null): void {
  const replay = parseReplay(text);
  const def = matchDefFromHeader(replay.header);
  const { sim, world } = createMatchSimulation(def);
  const session = new LockstepSession({ localPlayer: 'A' });
  const driver = new ReplayDriver(session, replay, vs === null ? {} : { vs: { aiTeam: 'B', difficulty: vs } });
  runMatch({
    sim,
    world,
    localTeam: replay.header.localTeam,
    presentationId: def.map?.presentation?.id,
    timeLimit: def.tuning.timeLimit,
    outcomes: def.ruleset?.hud?.outcomes,
    rules: hudRules(def),
    sightRings: def.ruleset?.hud?.sightRings,
    campaign: replay.header.mode === 'solo' && def.modeId === 'mission',
    characters: def.modeId === 'mission',
    fogLandmarks: musterLandmarks(def),
    driver,
    isDisconnected: () => false,
    onQuit: () => runMenu(),
    replay: true,
    pauseOnMenu: false,
  });
}

/**
 * The single-player launch parameters, or `null` for the online default. `?solo`
 * starts a local AI match with a per-launch random map; `?solo=<n>` pins the map
 * seed (the match after construction is deterministic regardless). `&difficulty=`
 * (`easy|medium|hard`) picks the AI's tier, defaulting to medium.
 */
function parseSolo(search: string): { seed: number; difficulty: Difficulty } | null {
  const params = new URLSearchParams(search);
  if (!params.has('solo')) return null;
  const raw = params.get('solo');
  const seed = raw === null || raw === '' ? randomSeed() : parseSeed(raw);
  return { seed, difficulty: parseDifficulty(params.get('difficulty')) };
}

/**
 * The always-on match log a mode wires into its session, or a no-op outside the
 * dev server. `onTurnApplied`/`observe` are the two lockstep taps; `decision` the
 * AI-trace tap; `start`/`flush`/`close` the lifecycle.
 */
interface MatchLog {
  readonly onTurnApplied?: TurnAppliedObserver;
  observe(sim: Simulation, tick: number): void;
  decision(team: SideId, trace: unknown): void;
  start(): void;
  flush(final?: boolean): void;
  close(): void;
}

/** The disabled log used in a production build (and any non-dev host). */
const NOOP_LOG: MatchLog = {
  observe: () => {},
  decision: () => {},
  start: () => {},
  flush: () => {},
  close: () => {},
};

/** Largest event count per POST — keeps each flush well under sendBeacon's 64 KiB cap. */
const LOG_BATCH = 32;

/**
 * Build the always-on match log for a dev session: a JSONL stream POSTed to the
 * Vite log sink at `/__log/<runId>` (→ `logs/<runId>.jsonl`), which — because the
 * sim is deterministic lockstep — doubles as the match's replay file. Buffered and
 * flushed every ~500 ms with `fetch(keepalive)`, plus a `sendBeacon` final flush on
 * page hide, so a quit mid-match still lands on disk. Returns {@link NOOP_LOG}
 * outside `import.meta.env.DEV`, so `build:web` bundles none of this. A failed POST
 * is swallowed here (the one sanctioned try/catch — the dev sink may be absent).
 */
function createMatchLog(
  mode: string,
  def: MatchDefinition,
  localTeam: SideId,
  difficulty: Difficulty | null,
  currentTick: () => number,
): MatchLog {
  if (!import.meta.env.DEV) return NOOP_LOG;

  const runId = `${Date.now()}-${mode}-${def.seed >>> 0}`;
  const url = `/__log/${runId}`;
  const buffer = new LogBuffer();
  const logger = new MatchLogger((event) => {
    buffer.push(event);
    if (buffer.size >= LOG_BATCH) flush(false);
  });

  function post(text: string, final: boolean): void {
    if (final && navigator.sendBeacon(url, new Blob([text], { type: 'application/x-ndjson' }))) return;
    void fetch(url, { method: 'POST', body: text, keepalive: final }).catch(() => {
      // No dev log sink (vite preview / static host): never throw into the game loop.
    });
  }
  function flush(final: boolean): void {
    for (let batch = buffer.takeBatch(LOG_BATCH); batch.length > 0; batch = buffer.takeBatch(LOG_BATCH)) {
      post(serializeEvents(batch), final && buffer.size === 0);
    }
  }

  const interval = window.setInterval(() => flush(false), 500);
  function onVisibility(): void {
    if (document.visibilityState === 'hidden') flush(true);
  }
  function onPageHide(): void {
    flush(true);
  }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  // Once closed (match resolved or quit) the taps go quiet: the match loop keeps
  // advancing no-op ticks over the frozen sim, so without this it would log a fresh
  // snapshot every second forever and leak the interval/listeners.
  let closed = false;

  return {
    onTurnApplied: (tick, player, order, grabbed) => {
      if (!closed) logger.order(tick, player, order, grabbed);
    },
    observe: (sim, tick) => {
      if (!closed) logger.observe(sim, tick);
    },
    decision: (team, trace) => {
      if (!closed) logger.decision(currentTick(), team, trace);
    },
    start: () =>
      logger.runStart({
        runId,
        mode,
        difficulty,
        localTeam,
        version: LOG_VERSION,
        wallClock: Date.now(),
        matchDef: cloneMatchDefinition(def),
      }),
    flush,
    close: () => {
      if (closed) return;
      closed = true;
      flush(true);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    },
  };
}

/** A finite integer map seed from a raw `?solo=` value; a bad value falls back to 0. */
function parseSeed(raw: string): number {
  const seed = Number(raw);
  return Number.isFinite(seed) ? seed | 0 : 0;
}

/** A fresh per-launch map seed. Terrain only; the match is deterministic thereafter. */
function randomSeed(): number {
  return (Math.random() * 0x1_0000_0000) | 0;
}

const MODE_NAMES: Record<SoloModeId, string> = {
  'linear-cp': 'Control Points',
  koth: 'King of the Hill',
  domination: 'Domination',
  'attack-defend': 'Attack / Defend',
  escort: 'Escort',
  ctf: 'Capture the Flag',
};
const savedSetup = (() => {
  try { return parseSetupPreferences(localStorage.getItem(SETUP_STORAGE_KEY)); }
  catch { return parseSetupPreferences(null); }
})();
let menuSelection: MenuState = { modeId: savedSetup.modeId, difficulty: savedSetup.difficulty };
let difficultyChosen = savedSetup.difficultyChosen;
let reinforcementsChoice: ReinforcementChoice = savedSetup.reinforcements;
let mapSizeChoice = savedSetup.mapSize;
let villagesChoice: VillageCount = savedSetup.villages;
/** Each mode's map: Random map unless the player has picked (and so saved) another. */
const selectedMapIds: Record<string, string> = {};
const mapStorageKey = (mode: string): string => mode === 'linear-cp' ? 'dots-5cp-map' : `dots-${mode}-map`;
for (const mode of AUTHORED_MODES) {
  const maps = listAuthoredMaps(mode);
  selectedMapIds[mode] = RANDOM_MAP_ID;
  try {
    const saved = localStorage.getItem(mapStorageKey(mode));
    if (saved === RANDOM_MAP_ID || maps.some(m => m.id === saved)) selectedMapIds[mode] = saved!;
  } catch { /* Storage is optional. */ }
}
/** The random map's seed on the setup screens: a fresh one for each match unless the player typed one. */
let menuSeed = rollSeed();
let menuSeedTyped = false;
/** After a match starts from the menu, the next one gets a new map unless the player chose this seed. */
function nextMenuSeed(): void {
  if (!menuSeedTyped) menuSeed = rollSeed();
}
/** The last random map drawn on the table, so moving between screens does not regenerate it. */
let randomPreview: { modeId: string; seed: number; size: MapSize; map: MapData } | null = null;
function randomMapPreview(modeId: string, seed: number, size: MapSize): MapData {
  if (randomPreview?.modeId !== modeId || randomPreview.seed !== seed || randomPreview.size !== size) randomPreview = { modeId, seed, size, map: proceduralMap(modeId, seed, size) };
  return randomPreview.map;
}
function currentSetup(): SetupPreferences {
  return { ...savedSetup, ...menuSelection, difficultyChosen, reinforcements: reinforcementsChoice, villages: villagesChoice, mapSize: mapSizeChoice };
}
function saveSetup(): void {
  try { localStorage.setItem(SETUP_STORAGE_KEY, serializeSetupPreferences(currentSetup())); }
  catch { /* Storage is optional. */ }
}
/** The player picked a difficulty (either picker, a `?difficulty=` link, or a campaign start): it is saved and shared. */
function chooseMenuDifficulty(difficulty: Difficulty): void {
  const chosen = chooseDifficulty(currentSetup(), difficulty);
  menuSelection = { ...menuSelection, difficulty: chosen.difficulty };
  difficultyChosen = chosen.difficultyChosen;
  saveSetup();
}

/**
 * The main menu over the table (`table/menu-dom.ts`), rebuilt on each return; the
 * module-level selections carry over. The field art starts loading once the menu has
 * had its first seconds to itself.
 */
function runMenu(stage?: TableStage): void {
  const artLater = setTimeout(loadFieldArt, 8000);
  const mapProblem = (modeId: SoloModeId, mapId: string): string | null => {
    if (mapId === RANDOM_MAP_ID) return null;
    const result = soloMatchDefinition(modeId, 0, menuSelection.difficulty, undefined, undefined, mapId);
    return result.ok ? null : result.reason;
  };
  capture('menu_opened', {});
  showMainMenu({
    onGuideOpened: () => capture('how_to_play_opened', {}),
    onLink: cta => capture('cta_clicked', { cta }),
    modes: MODE_NAMES,
    mode: menuSelection.modeId,
    difficulty: menuSelection.difficulty,
    reinforcements: reinforcementsChoice,
    villages: villagesChoice,
    maps: (modeId) => [RANDOM_MAP_CHOICE, ...listAuthoredMaps(modeId).map((map) => ({ id: map.id, name: map.name }))],
    randomMap: randomMapPreview,
    mapSize: mapSizeChoice,
    onMapSize: size => { mapSizeChoice = size; saveSetup(); },
    seed: menuSeed,
    onSeed: (seed, typed) => { menuSeed = seed; menuSeedTyped = typed; },
    mapFor: (modeId) => selectedMapIds[modeId]!,
    mapData: (modeId, mapId) => authoredMap(modeId, 0, mapId)!,
    problem: mapProblem,
    online: ONLINE_PLAY,
    frontX: frontLineX(loadCampaignProgress()),
    onTableReady: () => {
      clearTimeout(artLater);
      setTimeout(loadFieldArt, 1500);
      // The campaign map's washes and route, painted while the menu is idle so Campaign never waits for them.
      const prepare = (): void => { campaignDressing(loadCampaignProgress()); };
      if ('requestIdleCallback' in window) requestIdleCallback(prepare, { timeout: 4000 });
      else setTimeout(prepare, 2500);
    },
    guideHtml: document.querySelector<HTMLTemplateElement>('#controls-guide')!.innerHTML.replace('<details class="controls-guide">', '<details class="controls-guide" open>'),
    fx: loadFxPrefs(),
    onFx: (prefs) => { saveFxPrefs(prefs); audio.settings(prefs); },
    sound: (kind) => audio.play([{ kind, gain: kind === 'tap' ? 0.5 : 1, pitch: 0.94 + Math.random() * 0.12 }]),
    onMode: (modeId) => { menuSelection = { ...menuSelection, modeId }; saveSetup(); },
    onDifficulty: (difficulty) => chooseMenuDifficulty(difficulty),
    onReinforcements: (choice) => { reinforcementsChoice = choice; saveSetup(); },
    onVillages: (count) => { villagesChoice = count; saveSetup(); },
    onMap: (modeId, mapId) => {
      selectedMapIds[modeId] = mapId;
      try { localStorage.setItem(mapStorageKey(modeId), mapId); } catch { /* Storage is optional. */ }
    },
    onQuickStart: () => {
      const result = quickStartMatch(Math.random);
      if (!result.ok) {
        console.warn(result.reason);
        runMenu();
        return;
      }
      launchSolo(result.def, QUICK_START_DIFFICULTY, { quickStart: true });
    },
    onStartSolo: (modeId, mapId, landing, { seed, fog, villages, size }) => {
      menuSelection = { ...menuSelection, modeId };
      saveSetup();
      if (mapId === RANDOM_MAP_ID) nextMenuSeed();
      const result = mapId === RANDOM_MAP_ID
        ? proceduralMatchDefinition(modeId, seed, menuSelection.difficulty, reinforcementsChoice, 'extra', fog, villages, size)
        : fixedMatchDefinition(modeId, randomSeed(), menuSelection.difficulty, mapId, reinforcementsChoice, fog, villages);
      if (!result.ok) {
        console.warn(`solo setup failed for '${modeId}': ${result.reason}`);
        landing?.stage.dispose();
        landing?.leave();
        runMenu();
        return;
      }
      launchOnTable(landing, result.def.map?.bounds, () => launchSolo(result.def, menuSelection.difficulty));
    },
    ...(stage ? { stage } : {}),
    campaignMove: () => {
      const progress = loadCampaignProgress();
      if (campaignEntry(progress, readIntroSeen()) === 'intro') return { to: FULL_SHOT, inset: 0, ms: 1200, handoverMs: 1200 };
      const flight = campaignFlight(currentMission(progress));
      return { ...flight, ms: CAMPAIGN_FLIGHT_MS, handoverMs: 300 };
    },
    onCampaign: (live) => runCampaign(undefined, live),
    onCreateRoom: (reinforcements, setup) => {
      if (setup.map !== undefined) nextMenuSeed();
      startOnline({ mode: 'create', reinforcements, setup });
    },
    onJoinRoom: (code) => startOnline({ mode: 'join', code }),
  });
}

/**
 * The seed / theme the playground opens on, from optional `?theme=` / `?seed=` params —
 * so a rejected or interesting seed can be linked and investigated (spec: "the
 * playground must expose failure reasons so an invalid seed can be investigated"). An
 * unknown theme or a blank seed falls back to the default.
 */
function parsePlaygroundState(params: URLSearchParams): PlaygroundState {
  const themeParam = params.get('theme');
  const theme: Theme = listThemes().includes(themeParam as Theme) ? (themeParam as Theme) : DEFAULT_PLAYGROUND_STATE.theme;
  const seedParam = params.get('seed');
  const seed = seedParam === null || seedParam === '' ? DEFAULT_PLAYGROUND_STATE.seed : parseSeed(seedParam);
  return { theme, seed, overlay: DEFAULT_PLAYGROUND_STATE.overlay };
}

/**
 * Launch the map currently previewed in the playground. The exact generated map is
 * handed to the solo builder as an authored map (theme omitted), so the launched
 * geometry is a verbatim snapshot of the preview — never a fresh regeneration that
 * could diverge (spec: "the map launched by 'Play this map' is the map shown"). The
 * human plays side A vs an AI; quitting returns to the playground on the same state.
 */
function launchPlaygroundMap(view: PlaygroundView): void {
  if (!view.result.ok) return;
  const result = soloMatchDefinition('linear-cp', view.state.seed, DEFAULT_DIFFICULTY, view.result.map);
  if (!result.ok) {
    // The previewed map already passed validation, so this is defensive; surface the
    // reason and return to the playground rather than leave a dead button.
    console.warn(`playground launch failed: ${result.reason}`);
    runPlayground(view.state);
    return;
  }
  launchSolo(result.def, DEFAULT_DIFFICULTY, { onExit: () => runPlayground(view.state) });
}

/**
 * The dev-only `?playground` entry (spec §"Generation playground"): draw the generation
 * playground when its state changes and route taps through the pure playground model. A
 * theme / seed / overlay tap re-previews; RANDOM picks a fresh seed; "Play this map"
 * launches the exact previewed map. It redraws only when dirty (a tap or a resize) — the
 * preview is static, so there is no per-frame repaint — and otherwise mirrors the menu
 * overlay loop: a `launched` guard stops the loop and drops its listeners once a match
 * takes over the surface.
 */
function runPlayground(initial: PlaygroundState): void {
  let state = initial;
  let view: PlaygroundView = generatePlaygroundView(state);
  let launched = false;
  let dirty = true;

  function update(next: PlaygroundState): void {
    // Only the theme and seed feed the generator; an overlay toggle is a render-only
    // change, so reuse the current result instead of re-running generation.
    const regenerate = next.theme !== state.theme || next.seed !== state.seed;
    state = next;
    view = regenerate ? generatePlaygroundView(state) : { state, result: view.result };
    dirty = true;
  }

  function onTap(e: PointerEvent): void {
    if (launched) return;
    const viewport = { width: canvas.width, height: canvas.height };
    const region = hitTestPlayground(viewport, clientToCanvas(e.clientX, e.clientY));
    if (region === null) return;
    const result = applyPlaygroundTap(state, region);
    switch (result.action.kind) {
      case 'reseed-random':
        update({ ...result.state, seed: randomSeed() });
        return;
      case 'play':
        if (!view.result.ok) return; // nothing valid to launch
        launched = true;
        canvas.removeEventListener('pointerdown', onTap);
        window.removeEventListener('resize', onResize);
        launchPlaygroundMap(view);
        return;
      case 'none':
        update(result.state);
        return;
    }
  }

  function onResize(): void {
    dirty = true;
  }

  canvas.addEventListener('pointerdown', onTap);
  window.addEventListener('resize', onResize);

  function frame(): void {
    if (launched) return;
    if (dirty && canvas.width > 0 && canvas.height > 0) {
      renderPlayground(surface, view, { width: canvas.width, height: canvas.height });
      dirty = false;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

/** The selection setting for every pointer (nearest-first unless `?thumb=ring`), remembered on this device; see thumb-setting.ts. */
const THUMB_SELECT = (() => {
  let stored: string | null = null;
  try { stored = localStorage.getItem(THUMB_SELECT_KEY); } catch { /* storage blocked: the URL alone decides */ }
  const { mode, store } = thumbSelect(location.search, stored);
  if (store !== null) try { localStorage.setItem(THUMB_SELECT_KEY, store); } catch { /* Storage is optional. */ }
  return mode;
})();
const entryParams = new URLSearchParams(location.search);
const capture = startAnalytics(entryParams);
const roomParam = entryParams.get('room');
if (location.search.length > 1) loadFieldArt();
if (!ONLINE_PLAY && (entryParams.has('room') || entryParams.has('online'))) {
  // A static build has no rooms server: online links land on the menu, which says so.
  runMenu();
} else if (roomParam !== null && roomParam !== '') {
  // A shared join link (`?room=CODE`) drops straight into that room as the joiner.
  startOnline({ mode: 'join', code: roomParam });
} else if (entryParams.has('online')) {
  startOnline({ mode: 'create', reinforcements: reinforcementsChoice, setup: { map: { seed: rollSeed(), size: mapSizeChoice }, villages: villagesChoice } });
} else if (entryParams.has('campaign')) {
  runCampaign();
} else if (entryParams.has('scenario')) {
  startScenarioLink(scenarioEntry(entryParams)!, entryParams.get('difficulty'));
} else if (entryParams.has('replay')) {
  startReplay(entryParams.has('vs') ? parseDifficulty(entryParams.get('vs')) : null);
} else if (entryParams.has('procedural')) {
  // Prototype, not linked anywhere: `?procedural=<mode>&seed=<n>&difficulty=` plays that mode
  // vs the AI on the procedural map for the seed (a random seed when absent), under dark fog;
  // `&map=<fixed map id>` plays a fixed map the same way, for comparison. Villages are on (companies on top
  // of the pool); `&villages=replace` makes them the only reinforcements, `&villages=off` drops them.
  startProcedural(entryParams);
} else if (import.meta.env.DEV && entryParams.has('playground')) {
  // Dev-only: the generation playground. `build:web` drops this branch in production.
  runPlayground(parsePlaygroundState(entryParams));
} else {
  const solo = parseSolo(location.search);
  if (solo !== null) {
    startSolo(solo.seed, solo.difficulty);
  } else {
    runMenu();
  }
}
