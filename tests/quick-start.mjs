// Exercise the real solo launch and inspect the replay header from the dev server.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const context = await browser.newContext({ reducedMotion: 'reduce' });
try {
  const page = await context.newPage();
  await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
  await page.bringToFront();
  await page.goto(process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/');
  const home = page.getByRole('navigation', { name: 'Main menu' });
  const first = home.getByRole('button').first();
  assert.equal(await first.innerText(), 'Quick Start');
  assert(await first.evaluate(button => button === document.activeElement));
  await page.keyboard.press('Enter');
  await page.locator('#hud').waitFor();
  assert(await home.isHidden());

  await page.reload();
  await home.getByRole('button', { name: 'Play vs AI' }).click();
  await page.locator('#difficulty-choice').selectOption('hard');
  await page.locator('#reinforcements-choice').selectOption('unlimited');
  await page.locator('#villages-choice').selectOption('0');
  await page.locator('#fog-choice').selectOption('known');
  const seed = page.locator('[data-screen="solo"] [data-seed]');
  await seed.fill('123456789');
  await seed.blur();
  const saved = await page.evaluate(() => localStorage.getItem('dots-match-setup-v1'));
  await page.keyboard.press('Escape');
  const log = page.waitForRequest(req => req.url().includes('/__log/') && req.postData()?.includes('"run_start"'));
  await home.getByRole('button', { name: 'Quick Start' }).click();
  const { matchDef, difficulty, mode } = JSON.parse((await log).postData().split('\n')[0]);
  assert.equal(mode, 'solo');
  assert.equal(difficulty, 'medium');
  assert.equal(matchDef.modeId, 'domination');
  assert.equal(matchDef.fog, 'hidden');
  assert.notEqual(matchDef.seed, 123456789);
  assert.equal(matchDef.tuning.villages.sites.length, 4);
  assert.equal(matchDef.tuning.reinforcementPool, 100);
  assert(!matchDef.tuning.unlimitedReinforcements);
  assert.equal(await page.evaluate(() => localStorage.getItem('dots-match-setup-v1')), saved);
} finally {
  await context.close();
  await browser.close();
}
