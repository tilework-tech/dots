/**
 * The in-match HUD's DOM binder: dumb glue that applies a {@link HudViewModel} to an
 * HTML/SVG overlay. It holds no logic of its own — every string, colour, and
 * visibility decision is made by {@link hudViewModel} (which is unit-tested); this
 * module only creates nodes once and writes model values onto them, so it lives at
 * the same untested DOM boundary as the rest of `src/app`. Controls dispatch through
 * a settable {@link HudHandlers} so one overlay serves every match.
 *
 * Only trusted, model-derived values (side letters, counts, and fixed glyph names)
 * reach `innerHTML`; dynamic text like the clock, banner copy, and authored mission
 * objective is written via `textContent`. No external input is interpolated.
 */
import { reserveText } from '../render/hud';
import type { HudAlertModel, HudObjectiveModel, HudRaceModel, HudRaceSideModel, HudResultAction, HudSideModel, HudViewModel } from '../render/hud';

/** What the HUD's controls do; the active match sets these before showing the HUD. */
export interface HudHandlers {
  onMenuChange(open: boolean): void;
  onSelectIdle(): void;
  /** Leave the match and return to setup (in-play menu button and result-screen menu). */
  onMenu: () => void;
  /** Start a rematch (solo only). */
  onPlayAgain: () => void;
  /** Go on to the next mission (campaign only). */
  onNext: () => void;
}

/** The live overlay handle the match drives each frame. */
export interface HudController {
  /** Apply the latest presentation model to the overlay. */
  update(model: HudViewModel, deltaSeconds: number): void;
  readonly menuOpen: boolean;
  toggleMenu(): void;
  setIdle(visible: boolean, count: number | null): void;
  /** Show a one-off tip under the objective for `seconds`; a new match clears it. */
  showHint(text: string, seconds: number): void;
  /**
   * Show a short line of news under the warnings (a village changing hands) for a few
   * seconds, marked in `color`; it never pauses or blocks the map, and the newest two show.
   */
  showNotice(text: string, tone: 'gain' | 'loss' | 'news', color: string): void;
  /** Show or hide the whole overlay (hidden outside a match). */
  setVisible(visible: boolean): void;
  /** Point the controls at the current match's callbacks. */
  setHandlers(handlers: HudHandlers): void;
  /** Top of the area for off-screen alerts below the score chip, in client coordinates. */
  fieldTop(): number;
}

const NOTICE_LIMIT = 2;

/** The HUD's one menu button: three pencil lines. */
const MENU_ICON = '<svg class="hud-ico" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16" /></svg>';

/** An `<svg><use>` reference to a symbol defined once in `index.html`. */
function icon(name: string): string {
  return `<svg class="hud-ico"><use href="#i-${name}" /></svg>`;
}

/** A team-tinted tally chip: an icon (control ring / capture flag) and its count. */
function chip(name: string, label: string, value: number): string {
  return `<span class="hud-chip">${icon(name)}<span>${label}</span>${value}</span>`;
}

/** A side's control-score chip: its score, a pencil fill toward the target, and its current rate. */
function raceChip(r: HudRaceSideModel): string {
  const pct = Math.round(r.fraction * 1000) / 10;
  return `<span class="hud-chip hud-race" title="Progress toward victory">${icon('ring')}<span class="hud-race-score">${r.score}</span>`
    + `<span class="hud-race-bar" role="progressbar" aria-label="Score" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.floor(pct)}"><i style="width:${pct}%"></i><b></b><b></b></span>`
    + `${r.rate !== null ? `<span class="hud-race-rate">${r.rate}</span>` : ''}</span>`;
}

/** The race headline under the clock: the target, and who wins first at current rates. */
function raceHTML(r: HudRaceModel): string {
  const eta = r.eta === null
    ? ''
    : `<span class="hud-eta" style="--team:${r.eta.color}"><span class="hud-eta-who">${r.eta.mine ? 'You win in' : 'Enemy wins in'}</span> ${r.eta.clock}</span>`;
  return `<span class="hud-race-target hud-label">First to ${r.target} wins</span>${eta}`;
}

/** One side's readout markup, mirrored when it sits on the right edge. */
function unitHTML(s: HudSideModel): string {
  const right = s.align === 'right';
  const readout = `<div class="hud-readout${right ? ' hud-readout--right' : ''}">
      <span class="hud-dot"></span><span class="hud-side">${s.side}</span>
      ${s.count !== null ? `<span class="hud-count-wrap"><span class="hud-label">${s.label}</span><span class="hud-count"${Number.isFinite(s.count) ? '' : ' aria-label="unlimited" title="Unlimited reinforcements"'}>${reserveText(s.count)}</span></span>` : ''}<span class="hud-track"></span>
    </div>`;
  const tallies = [
    s.race !== null ? raceChip(s.race) : s.score !== null ? chip('ring', 'Score', s.score) : '',
    s.captures !== null ? chip('flag', 'Flags', s.captures) : '',
  ].join('');
  const chips = tallies !== '' ? `<div class="hud-chips">${tallies}</div>` : '';
  const inner = right ? chips + readout : readout + chips;
  return `<div class="hud-unit${right ? ' hud-unit--right' : ''}" style="--team:${s.color}">${inner}</div>`;
}

/** The compact objective readout: role glyph, round pips, setup flag, and target. */
function objectiveHTML(o: HudObjectiveModel): string {
  const glyph = o.role === 'attack' ? 'swords' : 'shield';
  const role = o.role === 'attack' ? 'Attack' : 'Defend';
  const pips = Array.from({ length: o.totalRounds }, (_, i) => `<i class="${i < o.round ? 'on' : ''}"></i>`).join('');
  const setup = o.setup ? '<span class="hud-obj-setup">Get ready</span>' : '';
  let target = '';
  if (o.targetPercent !== null) {
    target = `<span class="hud-obj-bar"><i style="width:${o.targetPercent}%"></i></span><span>${o.targetPercent}%</span>`;
  } else if (o.targetPoints !== null) {
    target = `<span>${o.targetPoints} ${o.targetPoints === 1 ? 'point' : 'points'}</span>`;
  }
  return `${icon(glyph)}<span class="hud-obj-role">${role}</span><span class="hud-pips">${pips}</span>${setup}${target}`;
}

/** One warning line about a loss that is coming. */
function alertNode(a: HudAlertModel): HTMLElement {
  const node = document.createElement('div');
  node.className = `hud-alert hud-alert--${a.level}${a.good === true ? ' hud-alert--good' : ''}`;
  node.innerHTML = icon('alert');
  node.append(a.text);
  return node;
}

/** Split the side readouts into the three top-bar zones by their resolved alignment. */
function zones(sides: HudSideModel[]): { left: string; center: string; right: string } {
  const pick = (align: HudSideModel['align']): string => sides.filter((s) => s.align === align).map(unitHTML).join('');
  return { left: pick('left'), center: pick('center'), right: pick('right') };
}

/** Set `textContent` only when it changed, so an unchanged frame touches nothing. */
function setText(node: Element, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** Set the `hidden` attribute to match `visible`. */
function setShown(node: HTMLElement, visible: boolean): void {
  if (node.hidden === visible) node.hidden = !visible;
}

/**
 * Build the overlay inside `root` once and return a controller that applies models to
 * it. Updates are gated on a shallow signature so a steady frame does no DOM work; the
 * clock (once per second) and count/objective/banner changes drive the only rewrites.
 */
export function createHud(root: HTMLElement): HudController {
  let handlers: HudHandlers | null = null;
  root.innerHTML = `
    <div class="hud-topbar">
      <div class="hud-left"></div>
      <div class="hud-spacer"></div>
      <div class="hud-clock">${icon('clock')}<span class="hud-clock-label hud-label"></span><span class="hud-time">--:--</span><span class="hud-race-head" hidden></span></div>
      <div class="hud-spacer"></div>
      <div class="hud-right"></div>
      <button class="hud-btn hud-menu" type="button" aria-label="Return to menu">${icon('exit')}<span>Menu</span></button>
    </div>
    <div class="hud-underbar">
      <div class="hud-center"></div>
      <div class="hud-overtime" hidden>${icon('hourglass')}<span>Overtime</span></div>
      <div class="hud-objective" hidden></div>
      <div class="hud-sr" role="status" aria-live="polite" aria-atomic="true"></div>
      <div class="hud-alerts" role="alert" aria-live="assertive"></div>
      <div class="hud-notices" role="status" aria-live="polite"></div>
      <div class="hud-hint" role="status" aria-live="polite" hidden></div>
    </div>
    <button class="hud-btn hud-icon-btn hud-more" type="button" aria-label="Menu" aria-expanded="false">${MENU_ICON}</button>
    <button class="hud-btn hud-icon-btn hud-idle" type="button" aria-label="Select idle units (I)" aria-keyshortcuts="I" title="Select idle units (I)" hidden>
      <span aria-live="polite"></span>
      <svg class="hud-ico" viewBox="0 0 28 28" aria-hidden="true">
        <path d="M5 8Q10 1 19 4T25 17Q22 26 12 25T3 13L5 8M7 7Q12 2 19 5" stroke-width="1.4"/>
        <g fill="currentColor" stroke="none"><circle cx="14" cy="10" r="2.7"/><circle cx="10" cy="17" r="2.7"/><circle cx="18" cy="17" r="2.7"/></g>
      </svg>
    </button>
    <div class="hud-panel" role="menu" hidden></div>
    <div class="hud-banner" hidden>
      <svg class="hud-ico hud-crown" hidden><use href="#i-crown" /></svg>
      <span class="hud-rule"></span>
      <h2 class="hud-title"></h2>
      <p class="hud-sub"></p>
      <div class="hud-stars" hidden></div>
      <p class="hud-star-note" hidden></p>
      <dl class="hud-stats" hidden></dl>
      <span class="hud-rule"></span>
      <div class="hud-actions" hidden>
        <button class="hud-btn hud-banner-menu" type="button">${icon('exit')}<span class="hud-exit-label">Menu</span></button>
        <button class="hud-btn hud-banner-again" type="button" hidden>${icon('replay')}<span>Play again</span></button>
        <button class="hud-btn hud-banner-next" type="button" hidden><span>Next mission</span>${icon('next')}</button>
      </div>
    </div>`;

  const q = <T extends Element>(sel: string): T => root.querySelector<T>(sel)!;
  const left = q<HTMLElement>('.hud-left');
  const right = q<HTMLElement>('.hud-right');
  const center = q<HTMLElement>('.hud-center');
  const time = q('.hud-time');
  const clock = q<HTMLElement>('.hud-clock');
  const clockLabel = q('.hud-clock-label');
  const raceHead = q<HTMLElement>('.hud-race-head');
  const menuBtn = q<HTMLButtonElement>('.hud-menu');
  const overtime = q<HTMLElement>('.hud-overtime');
  const objective = q<HTMLElement>('.hud-objective');
  const alerts = q<HTMLElement>('.hud-alerts');
  const hint = q<HTMLElement>('.hud-hint');
  const notices = q<HTMLElement>('.hud-notices');
  const clearNotices = () => notices.replaceChildren();
  let hintRemaining = 0;
  const clearHint = () => {
    hintRemaining = 0;
    setShown(hint, false);
  };
  const announce = q('.hud-sr');
  let shownAlerts = '';
  const banner = q<HTMLElement>('.hud-banner');
  const crown = q<SVGElement & HTMLElement>('.hud-crown');
  const title = q('.hud-title');
  const sub = q('.hud-sub');
  const actions = q<HTMLElement>('.hud-actions');
  const bannerMenu = q<HTMLButtonElement>('.hud-banner-menu');
  const bannerAgain = q<HTMLButtonElement>('.hud-banner-again');
  const bannerNext = q<HTMLButtonElement>('.hud-banner-next');
  const exitLabel = q('.hud-exit-label');
  const stars = q<HTMLElement>('.hud-stars');
  const starNote = q<HTMLElement>('.hud-star-note');
  const stats = q<HTMLElement>('.hud-stats');
  const topbar = q<HTMLElement>('.hud-topbar');

  /*
   * The HUD keeps to a small score/clock chip and two buttons; sound,
   * shake, fullscreen and quit move into the menu's panel when it opens (they are mounted
   * elsewhere, some after this, so they are gathered on each open).
   */
  const idle = q<HTMLButtonElement>('.hud-idle');
  const idleCount = q<HTMLElement>('.hud-idle span');
  idle.addEventListener('click', event => {
    handlers?.onSelectIdle();
    if (event.detail > 0) idle.blur();
  });
  const more = q<HTMLButtonElement>('.hud-more');
  const panel = q<HTMLElement>('.hud-panel');
  const quitLabel = menuBtn.querySelector('span');
  const resume = document.createElement('button');
  resume.className = 'hud-btn';
  resume.type = 'button';
  resume.textContent = 'Resume';
  const setPanel = (open: boolean) => {
    if (open === !panel.hidden || (open && more.hidden)) return;
    if (open) {
      const fx = root.querySelector<HTMLElement>('.fx-controls');
      const fullscreen = root.querySelector<HTMLElement>('.hud-fullscreen');
      panel.replaceChildren(...[resume, fx, fullscreen, menuBtn].filter((node): node is HTMLElement => node !== null));
      if (quitLabel) quitLabel.textContent = 'Leave match';
    }
    setShown(panel, open);
    more.setAttribute('aria-expanded', String(open));
    handlers?.onMenuChange(open);
  };
  resume.addEventListener('click', () => setPanel(false));
  more.addEventListener('click', (event) => {
    setPanel(panel.hidden);
    if (event.detail > 0) more.blur();
  });
  // A press anywhere else (the battlefield included) closes the menu.
  document.addEventListener('pointerdown', (event) => {
    if (panel.hidden) return;
    const inside = event.target instanceof Node && (panel.contains(event.target) || more.contains(event.target));
    if (!inside) setPanel(false);
  });
  panel.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('.hud-fullscreen') !== null) setPanel(false);
  });
  menuBtn.addEventListener('click', () => {
    setPanel(false);
    handlers?.onMenu();
  });
  bannerMenu.addEventListener('click', () => handlers?.onMenu());
  bannerAgain.addEventListener('click', () => handlers?.onPlayAgain());
  bannerNext.addEventListener('click', () => handlers?.onNext());


  let lastSig = '';
  return {
    get menuOpen() { return !panel.hidden; },
    toggleMenu() {
      setPanel(panel.hidden);
      if (!panel.hidden) resume.focus({ preventScroll: true });
    },
    setIdle(visible, count) {
      setShown(idle, visible);
      setText(idleCount, count === null ? '' : String(count));
    },
    fieldTop() {
      return topbar.getBoundingClientRect().bottom;
    },
    setHandlers(next): void {
      handlers = next;
    },
    showHint(text, seconds): void {
      clearHint();
      setText(hint, text);
      setShown(hint, true);
      hintRemaining = seconds;
    },
    showNotice(text, tone, color): void {
      const node = document.createElement('div');
      node.className = `hud-notice hud-notice--${tone}`;
      node.style.setProperty('--notice-ink', color);
      const mark = document.createElement('span');
      mark.className = 'hud-notice-mark';
      node.append(mark, text);
      notices.append(node);
      while (notices.childElementCount > NOTICE_LIMIT) notices.firstElementChild!.remove();
      node.addEventListener('animationend', () => node.remove(), { once: true });
    },
    setVisible(visible): void {
      setShown(root, visible);
      setShown(idle, false);
      setPanel(false);
      clearNotices();
      // Start each match with a clean overlay so the previous match's banner never
      // flashes between showing the HUD and the first `update()`.
      clearHint();
      if (visible) {
        setShown(banner, false);
        lastSig = '';
      }
    },
    update(model, deltaSeconds): void {
      if (hintRemaining > 0) {
        hintRemaining -= deltaSeconds;
        if (hintRemaining <= 0) clearHint();
      }
      const sig = JSON.stringify(model);
      if (sig === lastSig) return;
      lastSig = sig;

      setText(time, model.clock);
      setText(clockLabel, model.clockLabel ?? '');
      setShown(clock, model.clockLabel !== null);
      if (model.race !== null) raceHead.innerHTML = raceHTML(model.race);
      setShown(raceHead, model.race !== null);
      const grouped = zones(model.sides);
      left.innerHTML = grouped.left;
      right.innerHTML = grouped.right;
      center.innerHTML = grouped.center;

      setShown(menuBtn, model.showMenuButton);
      setShown(more, model.showMenuButton);
      if (!model.showMenuButton) setPanel(false);
      setShown(overtime, model.overtime);

      if (model.objective !== null) {
        objective.innerHTML = objectiveHTML(model.objective);
        setShown(objective, true);
      } else {
        setShown(objective, false);
      }

      // No objective strip: the objective is read out, its counters are drawn on the map.
      if (model.mission !== null) setText(announce, model.mission.text);
      const nextAlerts = JSON.stringify(model.alerts);
      if (nextAlerts !== shownAlerts) {
        shownAlerts = nextAlerts;
        alerts.replaceChildren(...model.alerts.map(alertNode));
      }

      if (model.banner !== null) {
        setText(title, model.banner.title);
        setText(sub, model.banner.subtitle);
        setShown(crown, model.banner.kind === 'win');
        setShown(actions, model.showResultActions);
        const result = model.result;
        const has = (a: HudResultAction) => result?.actions.includes(a) ?? false;
        setShown(bannerAgain, result === null ? model.showPlayAgain : has('retry'));
        setShown(bannerNext, has('next'));
        setText(exitLabel, has('map') ? 'Map' : 'Menu');
        for (const [button, action] of [[bannerMenu, has('map') ? 'map' : 'menu'], [bannerAgain, 'retry'], [bannerNext, 'next']] as const) {
          button.classList.toggle('hud-primary', result?.primary === action);
        }
        const rating = result?.stars;
        stars.replaceChildren();
        if (rating != null) {
          for (let n = 1; n <= 3; n++) {
            const star = document.createElement('span');
            star.className = n <= rating ? 'hud-star hud-star--on' : 'hud-star';
            star.style.animationDelay = `${0.25 + n * 0.3}s`;
            star.innerHTML = icon('star');
            stars.append(star);
          }
          stars.setAttribute('aria-label', `${rating} of 3 stars`);
        } else {
          stars.removeAttribute('aria-label');
        }
        setShown(stars, rating != null);
        setText(starNote, result?.starNote ?? '');
        setShown(starNote, result?.starNote != null);
        stats.replaceChildren(...(result?.stats ?? []).map((st) => {
          const cell = document.createElement('div');
          const dt = document.createElement('dt');
          const dd = document.createElement('dd');
          dt.textContent = st.label;
          dd.textContent = st.value;
          cell.append(dd, dt);
          return cell;
        }));
        setShown(stats, (result?.stats.length ?? 0) > 0);
        setShown(banner, true);
      } else {
        setShown(banner, false);
      }
    },
  };
}
