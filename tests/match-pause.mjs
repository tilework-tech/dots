/** Run against Vite for the live simulation clock and the two-player rooms server. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const context = await browser.newContext({ reducedMotion: 'reduce' });
await context.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
const page = await context.newPage();
const panel = page.locator('.hud-panel');
const menu = page.locator('.hud-more');
const escape = () => page.keyboard.press('Escape');
const elapsed = () => page.evaluate(() => window.__dotsMatch.sim.getElapsed());
const waitForPlay = t => page.waitForFunction(t => window.__dotsMatch.sim.getElapsed() > t, t);

try {
  await page.goto(base + '?procedural=domination&seed=22');
  await menu.waitFor();
  const unit = await page.evaluate(() => {
    const { sim, localTeam, toClient } = window.__dotsMatch;
    return toClient(sim.dots.find(dot => dot.side === localTeam).pos);
  });
  await page.mouse.move(unit.x, unit.y);
  await page.mouse.down();
  await page.waitForFunction(() => window.__dotsMatch.selection() !== null);
  await page.mouse.move(unit.x + 70, unit.y + 40);
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape'); // auto-repeat cannot also open the menu
  await page.keyboard.up('Escape');
  assert(await menu.isVisible() && await panel.isHidden());
  assert.equal(await page.evaluate(() => window.__dotsMatch.selection()), null);
  await page.mouse.up();
  await escape();
  assert(await panel.isVisible());
  const frozen = await elapsed();
  await page.waitForTimeout(500);
  assert.equal(await elapsed(), frozen);
  await escape();
  await waitForPlay(frozen);
  await menu.click();
  const viaButton = await elapsed();
  await page.waitForTimeout(500);
  assert.equal(await elapsed(), viaButton);
  await page.mouse.click(500, 350);
  await waitForPlay(viaButton);

  await page.goto(base + '?scenario=hunt&briefing=skip&difficulty=easy');
  const order = page.locator('.dialogue--blocking');
  await order.waitFor();
  await menu.click();
  const line = await order.innerText();
  await page.waitForTimeout(500);
  await escape();
  assert(await panel.isHidden());
  assert.equal(await order.innerText(), line);
  for (let i = 0; i < 8 && await order.isVisible(); i++) {
    await page.waitForTimeout(450);
    const previous = await order.innerText();
    await escape();
    await page.waitForFunction(text => document.querySelector('.dialogue--blocking')?.innerText !== text, previous);
    assert(await panel.isHidden());
  }
  assert(await order.isHidden());
  await waitForPlay(await elapsed());
  await escape();
  assert(await panel.isVisible());
  const campaign = await elapsed();
  await page.waitForTimeout(500);
  assert.equal(await elapsed(), campaign);
  await panel.getByRole('button', { name: 'Resume' }).click();
  await waitForPlay(campaign);

  await page.goto(base);
  await page.locator('[data-entry="online"]').click();
  await page.locator('.launch.online').click();
  const code = page.locator('.room-label input');
  await code.waitFor();
  const guest = await context.newPage();
  await guest.goto(base + '?room=' + await code.inputValue());
  await page.bringToFront();
  await page.locator('.lobby-start').click();
  await menu.waitFor();
  await waitForPlay(0);
  await escape();
  assert(await panel.isVisible());
  await waitForPlay(await elapsed() + 1);
  assert(await panel.isVisible());
  await escape();
  assert(await panel.isHidden());
} finally {
  await context.close();
  await browser.close();
}
