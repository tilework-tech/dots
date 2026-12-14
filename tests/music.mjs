/** Exercise the shared preference across both menus in a running build. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const page = await browser.contexts()[0].newPage();
await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
let before;
const audio = [];
page.on('request', req => { if (new URL(req.url()).pathname.endsWith('.mp3')) audio.push(req.url()); });
try {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  before = await page.evaluate(() => localStorage.getItem('dots.fx'));
  await page.evaluate(() => localStorage.removeItem('dots.fx'));
  await page.reload();
  const settings = page.locator('[data-entry="settings"]');
  await settings.click();
  const music = page.getByRole('checkbox', { name: 'Music' });
  assert(await music.isVisible());
  await music.uncheck();
  await page.goto(new URL('?procedural=domination&seed=22', base).href);
  await page.locator('.hud-more').click();
  const toggle = page.getByRole('button', { name: 'Music' });
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await page.locator('.fx-sound').click();
  await page.goto(base);
  await settings.click();
  assert(await music.isChecked());
  assert(!await page.getByRole('checkbox', { name: 'Sound' }).isChecked());
  assert.deepEqual(audio, []);
} finally {
  await page.evaluate(value => value == null ? localStorage.removeItem('dots.fx') : localStorage.setItem('dots.fx', value), before);
  await page.close();
  await browser.close();
}
