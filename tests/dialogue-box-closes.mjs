/**
 * Real browser regression: tapping through a mission's opening order, when nothing else is
 * queued to say, takes the box off the screen. The box used to stay up, still reading "Tap to
 * continue", with play running and taps going to the map (phone testers, mobile pass
 * 2026-12-12). Pass opens with a three-line order and then nothing; landscape-phone touch.
 *
 *   npm run dev -- --host 127.0.0.1 --port 5173 && node tests/dialogue-box-closes.mjs
 */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ executablePath: process.env.DOTS_CHROME ?? '/opt/google/chrome/chrome', headless: !process.env.HEADED });
const context = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
await context.addInitScript(() => localStorage.setItem('dots.hint.split.seen', '1'));
const page = await context.newPage();
await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
await page.goto(`${base}?scenario=pass&briefing=skip`);
await page.locator('.dialogue--blocking').waitFor({ timeout: 15000 });
for (let i = 0; i < 20 && await page.evaluate(() => window.__dotsMatch.dialogue.blocking); i++) {
  await page.touchscreen.tap(560, 250);
  await page.waitForTimeout(400);
}
assert.equal(await page.evaluate(() => window.__dotsMatch.dialogue.blocking), false, 'the opening order closed');
await page.waitForTimeout(500);
const state = await page.evaluate(() => {
  const m = window.__dotsMatch;
  const box = document.querySelector('.dialogue');
  return { view: m.dialogue.view(performance.now() / 1000), boxClass: box.className, veilHidden: document.querySelector('.dialogue-veil').hidden };
});
if (state.view === null) assert.match(state.boxClass, /dialogue--silent/, `no line, so the box is silent (was "${state.boxClass}")`);
else assert.doesNotMatch(state.boxClass, /dialogue--blocking/, 'a line still up after the order is not drawn as an open order');
assert.equal(state.veilHidden, true, 'the veil is lifted');
console.log('ok', JSON.stringify({ boxClass: state.boxClass, line: state.view?.text ?? null }));
await browser.close();
