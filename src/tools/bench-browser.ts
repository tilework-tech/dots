/**
 * Browser performance benchmark (run via `npm run bench:browser -- [flags]`, tsx).
 *
 *   npm run bench:record -- --case mission:castle     # once: write the replay log it plays
 *   npm run bench:browser -- --live --production --case linear-cp:union-station # live AI, without dev logging
 *   npm run bench:browser -- --live --cdp http://127.0.0.1:9222 # reuse session Chrome
 *   npm run bench:browser                                 # frames: desktop + mobile, CPU 4x throttled
 *   npm run bench:browser -- --case mission:enemy-railhead --seconds 20 --throttle 1
 *   npm run bench:browser -- --screenshots .bench      # also save the last frame per profile
 *   npm run bench:browser -- --cpu-profile .bench/frames  # also write a JS CPU profile per profile
 *   npm run bench:browser -- --load                        # first load of the production build
 *
 * Frames mode starts the Vite dev server, opens `?replay`, picks the recorded
 * `logs/bench-<case>.jsonl` and plays it through the real render loop while recording
 * every requestAnimationFrame interval, long tasks (>50 ms) and V8 GC pauses (from a
 * Chrome trace). Load mode builds the Pages bundle, serves it with `vite preview`, and
 * times a cold load of the menu (its column, then the 3D table) and of a mission
 * (`?scenario=`) to its first match frame.
 *
 * Chrome comes from `CHROME_PATH` (default `/usr/bin/google-chrome`). Absolute numbers
 * depend on the machine; compare runs on the same one.
 */

import { execSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { createServer, preview } from 'vite';
import { replayRows } from '../replay/menu';

interface Profile {
  name: string;
  context: BrowserContextOptions;
}

const PROFILES: Record<string, Profile> = {
  desktop: { name: 'desktop', context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  mobile: {
    name: 'mobile',
    context: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.625, isMobile: true, hasTouch: true },
  },
};

function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}

function pct(sorted: readonly number[], p: number): number {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
}

/** Recorder injected before any page script: every rAF timestamp plus long tasks. */
const RECORDER = `
  window.__bench = { frames: [], longTasks: [], recording: false };
  (function loop(t) {
    if (window.__bench.recording) window.__bench.frames.push(t);
    requestAnimationFrame(loop);
  })(0);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (window.__bench.recording) window.__bench.longTasks.push(e.duration);
  }).observe({ type: 'longtask', buffered: false });
`;

interface FrameStats {
  profile: string;
  frames: number;
  fps: number;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Share of frames that took longer than 1.5 vsyncs (a visibly dropped frame). */
  jankPct: number;
  longTasks: number;
  longTaskMs: number;
  gcCount: number;
  gcMs: number;
}

async function gcFromTrace(trace: Buffer): Promise<{ count: number; ms: number }> {
  const events = (JSON.parse(trace.toString()) as {
    traceEvents: { name: string; ph: string; pid: number; tid: number; ts: number; dur?: number }[];
  }).traceEvents;
  const start = events.find(e => e.name === 'dots-bench-start');
  const end = events.find(e => e.name === 'dots-bench-end' && e.pid === start?.pid && e.tid === start.tid);
  if (start === undefined || end === undefined) throw new Error('benchmark trace is missing its renderer window');
  let count = 0;
  let us = 0;
  for (const e of events) {
    if ((e.name === 'MinorGC' || e.name === 'MajorGC') && e.ph === 'X' &&
      e.pid === start.pid && e.tid === start.tid && e.ts >= start.ts && e.ts < end.ts) {
      count += 1;
      us += e.dur ?? 0;
    }
  }
  return { count, ms: us / 1000 };
}

async function measureFrames(browser: Browser, base: string, profile: Profile, file: string, seconds: number, throttle: number, warmup: number, shots: string | null, live: boolean): Promise<FrameStats> {
  const context = await browser.newContext(profile.context);
  const page = await context.newPage();
  await page.addInitScript(RECORDER);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  if (live) {
    const [mode, id] = file.split(':');
    if (mode === 'mission') {
      await page.goto(`${base}/?scenario=${encodeURIComponent(id!)}&difficulty=hard&briefing=skip`);
    } else {
      await page.goto(base);
      await page.click('[data-entry="solo"]');
      await page.check(`#mode-choice input[value="${mode!}"]`, { force: true });
      await page.selectOption('#difficulty-choice', 'hard');
      await page.selectOption('#map-choice', id!);
      await page.click('[data-screen="solo"] .launch');
    }
    await page.waitForSelector('#hud:not([hidden])', { state: 'attached' });
  } else {
    await page.goto(`${base}/?replay`);
    await page.waitForTimeout(1500);
    const files = (await page.evaluate(() => fetch('/__log').then((r) => r.json()))) as string[];
    const vp = profile.context.viewport!;
    const row = replayRows(files, vp).find((r) => r.file === file);
    if (row === undefined) throw new Error(`${file} is not in logs/; run npm run bench:record first`);
    await page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
  }
  await page.waitForTimeout(warmup * 1000);
  const cpuProfile = flagValue(process.argv.slice(2), '--cpu-profile');
  if (cpuProfile !== null) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
    await cdp.send('Profiler.start');
  }
  await browser.startTracing(page, { categories: ['devtools.timeline', 'v8', 'disabled-by-default-devtools.timeline', 'blink.user_timing'] });
  await page.evaluate("window.__bench.recording = true; performance.mark('dots-bench-start');");
  await page.waitForTimeout(seconds * 1000);
  const data = (await page.evaluate(
    '(() => { const b = window.__bench; performance.mark("dots-bench-end"); b.recording = false; return { frames: b.frames, longTasks: b.longTasks }; })()',
  )) as { frames: number[]; longTasks: number[] };
  const gc = await gcFromTrace(await browser.stopTracing());
  if (cpuProfile !== null) {
    const { profile: prof } = (await cdp.send('Profiler.stop')) as { profile: unknown };
    writeFileSync(`${cpuProfile}-${profile.name}.cpuprofile`, JSON.stringify(prof));
  }
  if (shots !== null) await page.screenshot({ path: `${shots}/${profile.name}.png` });
  await context.close();

  const intervals = data.frames.slice(1).map((t, i) => t - data.frames[i]!);
  const sorted = [...intervals].sort((a, b) => a - b);
  const span = data.frames.length > 1 ? data.frames[data.frames.length - 1]! - data.frames[0]! : 1;
  return {
    profile: profile.name,
    frames: intervals.length,
    fps: (intervals.length * 1000) / span,
    meanMs: span / Math.max(1, intervals.length),
    p50Ms: pct(sorted, 0.5),
    p95Ms: pct(sorted, 0.95),
    p99Ms: pct(sorted, 0.99),
    maxMs: sorted[sorted.length - 1] ?? 0,
    jankPct: (100 * intervals.filter((d) => d > 25).length) / Math.max(1, intervals.length),
    longTasks: data.longTasks.length,
    longTaskMs: data.longTasks.reduce((s, d) => s + d, 0),
    gcCount: gc.count,
    gcMs: gc.ms,
  };
}

interface LoadStats {
  profile: string;
  url: string;
  transferKb: number;
  domContentLoadedMs: number;
  loadMs: number;
  /** Navigation start to the first animation frame after the page's own scripts settle into their loop. */
  readyMs: number;
  /** The menu only: when the 3D table had drawn its first frame, and everything fetched by then. */
  tableMs?: number;
  tableKb?: number;
  longTaskMs: number;
}

async function measureLoad(browser: Browser, base: string, profile: Profile, path: string, throttle: number, readySelector: string, tableSelector?: string): Promise<LoadStats> {
  const context = await browser.newContext(profile.context);
  const page = await context.newPage();
  await page.addInitScript(RECORDER + 'window.__bench.recording = true;');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  let bytes = 0;
  cdp.on('Network.loadingFinished', (e: { encodedDataLength: number }) => { bytes += e.encodedDataLength; });
  await page.goto(`${base}${path}`, { waitUntil: 'load' });
  await page.waitForSelector(readySelector, { state: 'attached', timeout: 120_000 });
  // The menu marks the moment its column is in the page; otherwise, when the selector was seen.
  const readyMs = (await page.evaluate(`(performance.getEntriesByName('dots:menu-ready')[0]?.startTime) ?? performance.now()`)) as number;
  await page.waitForTimeout(500);
  const firstKb = bytes / 1024;
  let table: { tableMs: number; tableKb: number } | undefined;
  if (tableSelector !== undefined) {
    await page.waitForSelector(tableSelector, { state: 'attached', timeout: 60_000 });
    const tableMs = (await page.evaluate('performance.now()')) as number;
    await page.waitForTimeout(500);
    table = { tableMs, tableKb: bytes / 1024 };
  }
  const nav = (await page.evaluate(`(() => {
    const n = performance.getEntriesByType('navigation')[0];
    return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd, longTaskMs: window.__bench.longTasks.reduce((s, d) => s + d, 0) };
  })()`)) as { dcl: number; load: number; longTaskMs: number };
  await context.close();
  return { profile: profile.name, url: path, transferKb: firstKb, domContentLoadedMs: nav.dcl, loadMs: nav.load, readyMs, ...table, longTaskMs: nav.longTaskMs };
}

function table(rows: readonly object[]): void {
  console.table(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? Number(v.toFixed(1)) : v]))));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const throttle = Number(flagValue(args, '--throttle') ?? 4);
  const profiles = (flagValue(args, '--profiles') ?? 'desktop,mobile').split(',').map((p) => PROFILES[p]!);
  const jsonPath = flagValue(args, '--json');
  const endpoint = flagValue(args, '--cdp');
  const browser = endpoint === null ? await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--enable-precise-memory-info'] }) : await chromium.connectOverCDP(endpoint);
  const out: object[] = [];
  try {
    if (args.includes('--load')) {
      if (!args.includes('--no-build')) execSync('npm run build:pages', { stdio: 'inherit' });
      const server = await preview({ base: '/projects-dots/', preview: { port: 4317, strictPort: true, host: '127.0.0.1' } });
      const base = 'http://127.0.0.1:4317/projects-dots';
      const mission = flagValue(args, '--case')?.replace('mission:', '') ?? 'castle';
      try {
        for (const profile of profiles) {
          for (let run = 0; run < 3; run++) {
            out.push(await measureLoad(browser, base, profile, '/', throttle, '#mode-choice', '.table-stage[data-table="3d"]'));
            out.push(await measureLoad(browser, base, profile, `/?scenario=${mission}&briefing=skip`, throttle, '#hud:not([hidden])'));
          }
        }
      } finally {
        server.httpServer.close();
      }
    } else {
      const caseId = flagValue(args, '--case') ?? 'mission:castle';
      const live = args.includes('--live');
      const file = live ? caseId : `bench-${caseId.replaceAll(':', '-')}.jsonl`;
      if (!live && !readdirSync('logs').includes(file)) throw new Error(`logs/${file} missing; run npm run bench:record -- --case ${caseId}`);
      const seconds = Number(flagValue(args, '--seconds') ?? 30);
      const warmup = Number(flagValue(args, '--warmup') ?? 5);
      const production = args.includes('--production');
      if (production && !live) throw new Error('--production frames require --live');
      if (production && !args.includes('--no-build')) execSync('npm run build:web', { stdio: 'inherit' });
      const server = production
        ? await preview({ preview: { port: 4318, strictPort: true, host: '127.0.0.1' } })
        : await createServer({ server: { port: 4318, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
      if ('listen' in server) await server.listen();
      try {
        for (const profile of profiles) out.push(await measureFrames(browser, 'http://127.0.0.1:4318', profile, file, seconds, throttle, warmup, flagValue(args, '--screenshots'), live));
      } finally {
        await server.close();
      }
    }
  } finally {
    await browser.close();
  }
  table(out);
  if (jsonPath !== null) writeFileSync(jsonPath, JSON.stringify(out, null, 2) + '\n');
}

void main();
