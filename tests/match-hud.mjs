/** Check the live match controls against a running build in the session browser. */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP(process.env.DOTS_CDP_URL ?? 'http://127.0.0.1:9222');
const page = await browser.contexts()[0].newPage();
await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
try {
  await page.setViewportSize({ width: 1440, height: 900 });
  const url = new URL(process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/');
  url.search = '?procedural=domination&seed=22';
  await page.goto(url.href, { waitUntil: 'load' });
  const hud = page.locator('#hud');
  const menu = hud.locator('.hud-more');
  await menu.waitFor({ state: 'visible' });
  const chip = await hud.locator('.hud-topbar').boundingBox();
  const button = await menu.boundingBox();
  assert(chip.x > 0 && chip.x + chip.width < button.x);
  assert.equal(await hud.getByRole('progressbar').count(), 2);
  assert(await hud.locator('.hud-time').isVisible());
  await page.mouse.move(720, 450);
  const ctrlWheel = element => element.evaluate(target => {
    const wheel = new WheelEvent('wheel', {
      bubbles: true, cancelable: true, ctrlKey: true, clientX: 720, clientY: 450, deltaY: -100,
    });
    target.dispatchEvent(wheel);
    return wheel.defaultPrevented;
  });
  assert(await ctrlWheel(page.locator('#game')), 'Prevent browser zoom over the map');
  const pan = await page.locator('#game').evaluate(canvas => {
    const origin = () => window.__dotsMatch?.toClient({ x: 0, y: 0 });
    const before = origin();
    canvas.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, clientX: 720, clientY: 450, deltaX: 30, deltaY: -20,
    }));
    const after = origin();
    // World projection is available on the development server only.
    return before && { x: after.x - before.x, y: after.y - before.y };
  });
  if (pan) {
    assert(Math.abs(pan.x + 30) < 0.01);
    assert(Math.abs(pan.y - 20) < 0.01);
  }
  assert(await ctrlWheel(menu), 'Prevent browser zoom over the match controls');
  await menu.click();
  const panel = hud.locator('.hud-panel');
  assert(await panel.locator('.fx-sound').isVisible());
  assert(await panel.getByRole('button', { name: 'Music' }).isVisible());
  assert(await panel.locator('.hud-menu').isVisible());
  const fullscreen = await page.evaluate(() => document.fullscreenEnabled);
  assert.equal(await panel.getByRole('button').count(), fullscreen ? 5 : 4);
  if (fullscreen) {
    assert(await panel.locator('.hud-fullscreen').isVisible());
  }
  await page.mouse.click(720, 450);
  assert(await panel.isHidden());
  await hud.getByRole('button', { name: /select idle/i }).waitFor();
  assert(await menu.isVisible());
  assert.equal(await hud.getByRole('button').count(), 2);
  await page.keyboard.press('Escape');
  const resume = panel.getByRole('button', { name: 'Resume' });
  assert(await resume.isVisible());
  const time = hud.locator('.hud-time');
  const paused = await time.innerText();
  await page.waitForTimeout(1500);
  assert.equal(await time.innerText(), paused);
  await page.keyboard.press('Escape');
  assert(await panel.isHidden());
  await page.waitForFunction(t => document.querySelector('.hud-time').textContent !== t, paused);
  await menu.click();
  await resume.click();
  assert(await panel.isHidden());
  await page.keyboard.press('Escape');
  await panel.locator('.hud-menu').click();
  await hud.waitFor({ state: 'hidden' });
} finally {
  await page.close();
  await browser.close();
}
