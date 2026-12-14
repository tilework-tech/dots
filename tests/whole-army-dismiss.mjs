/** Continuing an order must not count as a tap on the battlefield or interrupt a drag. */
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const base = process.env.DOTS_TEST_URL ?? 'http://127.0.0.1:5173/';
const browser = process.env.DOTS_CDP_URL
  ? await chromium.connectOverCDP(process.env.DOTS_CDP_URL).catch(() => { throw new Error('Could not connect to Chrome'); })
  : await chromium.launch({ executablePath: process.env.DOTS_CHROME ?? '/opt/google/chrome/chrome', headless: !process.env.HEADED });
const shapes = {
  desktop: { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' },
  phone: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, reducedMotion: 'reduce' },
};
const failures = [];
let orderSeq = 100000;

for (const [device, shape] of Object.entries(shapes)) {
  const context = await browser.newContext(shape);
  await context.addInitScript(() => localStorage.setItem('dots.hint.split.seen', '1'));
  const page = await context.newPage();
  await page.addInitScript(() => { window.__DOTS_NO_ANALYTICS__ = true; });
  const cdp = await context.newCDPSession(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}?scenario=hunt&briefing=skip&difficulty=easy`);
  await page.waitForFunction(() => window.__dotsMatch !== undefined);
  await page.evaluate(() => {
    const d = window.__dotsMatch.driver; const queue = d.queueOrder.bind(d);
    window.__sent = [];
    d.queueOrder = (o) => { window.__sent.push(o.selection.kind); return queue(o); };
  });
  const phone = device === 'phone';
  const sleep = (ms) => page.waitForTimeout(ms);
  const touch = (type, p) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: p.x, y: p.y }] });
  const tap = async (p) => { if (phone) { await touch('touchStart', p); await sleep(60); await touch('touchEnd', p); } else await page.mouse.click(p.x, p.y); await sleep(200); };
  const state = () => page.evaluate(() => ({
    blocking: window.__dotsMatch.dialogue.blocking,
    text: document.querySelector('.dialogue-text')?.textContent ?? '',
    sent: [...window.__sent],
    elapsed: window.__dotsMatch.sim.getElapsed(),
  }));
  const hunters = () => page.evaluate(() => { const m = window.__dotsMatch; const ds = m.sim.dots.filter(d => /^hunter-[456]$/.test(d.entityId ?? '') && d.hp > 0); return m.toClient({ x: ds.reduce((a, d) => a + d.pos.x, 0) / ds.length, y: ds.reduce((a, d) => a + d.pos.y, 0) / ds.length }); });
  /** Have a character give a fresh two-line order; resolves once it holds play and can be continued. */
  async function openOrder() {
    const tag = ++orderSeq;
    await page.evaluate((tag) => {
      const m = window.__dotsMatch;
      m.dialogue.receive([{ seq: tag, tick: m.sim.getTick?.() ?? 0, order: true, pause: true, urgent: true, target: null, lines: [{ speaker: 'maren', text: `First line ${tag}.` }, { speaker: 'maren', text: `Second line ${tag}.` }] }],
        { simSeconds: m.sim.getElapsed(), now: performance.now() / 1000, fightStartedAt: null });
    }, tag);
    await page.waitForFunction(() => window.__dotsMatch.dialogue.blocking, null, { timeout: 5000 });
    await sleep(600); // past the tap guard after a line opens
    return tag;
  }
  async function closeOrder() { for (let i = 0; i < 8 && (await state()).blocking; i++) { await page.keyboard.press('Space'); await sleep(450); } }
  async function check(name, fn) {
    try { await fn(); console.log(`ok   ${device} ${name}`); }
    catch (e) { failures.push(`${device} ${name}: ${e.message}`); console.log(`FAIL ${device} ${name}\n     ${e.message.split('\n').join('\n     ')}`); }
    await closeOrder();
  }

  await page.locator('.dialogue--blocking').waitFor({ timeout: 30000 });
  await closeOrder();

  await check('Space and Enter advance an order without sending troops', async () => {
    const tag = await openOrder();
    await page.keyboard.press('Space'); await sleep(450);
    assert.match((await state()).text, new RegExp(`Second line ${tag}`));
    await page.keyboard.press('Enter'); await sleep(450);
    assert.equal((await state()).blocking, false);
    assert.deepEqual((await state()).sent, []);
  });

  await check('dismissing an order and tapping once does not send troops', async () => {
    const pos = await hunters();
    await openOrder();
    await page.keyboard.press('Space'); await sleep(550);
    await tap(pos);
    assert.equal((await state()).blocking, false);
    await tap(pos);
    assert.deepEqual((await state()).sent, []);
  });

  await check('the reading pause holds play until the order is continued', async () => {
    await openOrder();
    const before = (await state()).elapsed; await sleep(1000);
    assert.equal((await state()).elapsed, before, 'play ran under an open order');
    await closeOrder();
    await sleep(500);
    assert.ok((await state()).elapsed > before, 'play did not resume');
  });

  await check('two presses send one whole-army order without a button', async () => {
    assert.equal(await page.locator('.grab-all').count(), 0);
    const pos = await hunters();
    await tap(pos);
    await tap(pos);
    assert.deepEqual((await state()).sent, ['all']);
  });

  await check('a drag underway when an order arrives is delivered exactly once', async () => {
    await page.evaluate(() => { window.__sent.length = 0; });
    const from = await hunters();
    if (phone) await touch('touchStart', from); else { await page.mouse.move(from.x, from.y); await page.mouse.down(); }
    await sleep(700);
    const steps = [1, 2, 3, 4, 5, 6].map(i => ({ x: from.x + i * 10, y: from.y + i * 8 }));
    for (const p of steps.slice(0, 3)) { if (phone) await touch('touchMove', p); else await page.mouse.move(p.x, p.y); await sleep(30); }
    const tag = ++orderSeq;
    await page.evaluate((tag) => { const m = window.__dotsMatch; m.dialogue.receive([{ seq: tag, tick: 0, order: true, pause: true, urgent: true, target: null, lines: [{ speaker: 'maren', text: `Mid-drag ${tag}.` }] }], { simSeconds: m.sim.getElapsed(), now: performance.now() / 1000, fightStartedAt: null, holding: true }); }, tag);
    await page.keyboard.press('Space'); // a Space during the drag must not cost the drag
    for (const p of steps.slice(3)) { if (phone) await touch('touchMove', p); else await page.mouse.move(p.x, p.y); await sleep(30); }
    if (phone) await touch('touchEnd', steps[5]); else await page.mouse.up();
    await page.waitForFunction(() => window.__dotsMatch.dialogue.blocking, null, { timeout: 5000 });
    assert.deepEqual((await state()).sent, ['ids'], 'the drag was not delivered exactly once');
    await closeOrder();
    assert.deepEqual((await state()).sent, ['ids'], 'continuing the order sent another');
  });

  if (errors.length > 0) failures.push(`${device} page errors: ${errors.join(' | ')}`);
  await context.close();
}
await browser.close();
if (failures.length > 0) { console.error(`\n${failures.length} failed`); process.exit(1); }
console.log('\nall passed');
