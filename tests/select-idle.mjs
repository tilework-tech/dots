/** Run with Vite and Chrome over CDP. Exercise the same match controls as a player. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const context = await browser.newContext({ reducedMotion: 'reduce' });
await context.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
const page = await context.newPage();
const idle = page.getByRole('button', { name: /select idle/i });
const selected = () => page.waitForFunction(() => window.__dotsMatch.selection()?.grabbed > 0);

async function orderSelection(player) {
  const { count, standing } = await player.evaluate(() => {
    const { sim, localTeam, selection } = window.__dotsMatch;
    const troops = sim.dots.filter(d => d.owner === localTeam && (!d.target || d.arrived));
    return { count: selection().grabbed, standing: troops.map(d => [d.id, d.order]) };
  });
  assert(count > 0);
  await player.mouse.click(650, 350);
  await player.waitForFunction(({ count, standing }) => {
    const { sim, selection } = window.__dotsMatch;
    const before = new Map(standing);
    const moved = sim.dots.filter(d => before.has(d.id) && before.get(d.id) !== d.order);
    return selection() === null && moved.length === count;
  }, { count, standing });
}

try {
  await page.goto(base + '?procedural=domination&seed=22');
  await page.locator('.hud-more').waitFor();
  assert(await idle.isVisible());
  await idle.click();
  await selected();
  await page.keyboard.press('Escape');
  assert(await page.locator('.hud-panel').isHidden());
  await page.keyboard.press('Control+i');
  assert.equal(await page.evaluate(() => window.__dotsMatch.selection()), null);
  await page.keyboard.press('i');
  await selected();
  await orderSelection(page);
  await idle.click();
  await idle.getByText('0', { exact: true }).waitFor({ timeout: 1500 });
  await idle.getByText('0', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__dotsMatch.selection()), null);

  await page.goto(base + '?scenario=hunt&briefing=skip&difficulty=easy');
  await page.locator('.dialogue--blocking').waitFor();
  await page.keyboard.press('i');
  assert.equal(await page.evaluate(() => window.__dotsMatch.selection()), null);
  for (let i = 0; i < 8 && await page.locator('.dialogue--blocking').isVisible(); i++) {
    await page.waitForTimeout(450);
    await page.keyboard.press('Space');
  }
  await idle.click();
  await selected();
  await orderSelection(page);

  await page.goto(base);
  await page.locator('[data-entry="online"]').click();
  await page.locator('.launch.online').click();
  await page.locator('.room-label input').waitFor();
  const guest = await context.newPage();
  await guest.goto(base + '?room=' + await page.locator('.room-label input').inputValue());
  await page.bringToFront();
  await page.locator('.lobby-start').click();
  await guest.bringToFront();
  await guest.getByRole('button', { name: /select idle/i }).click();
  await guest.waitForFunction(() => window.__dotsMatch.selection()?.grabbed > 0);
  await orderSelection(guest);
} finally {
  await context.close();
  await browser.close();
}
