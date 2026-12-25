// Captures homepage, modals, lobby and mobile in-game screens for visual QA.
// Usage: npx tsx scripts/qa-screens.ts [prodUrl] [fastUrl]
import { chromium, type Page } from 'playwright';
import fs from 'node:fs';

const prod = process.argv[2] || 'http://127.0.0.1:8787';
const fast = process.argv[3] || 'http://127.0.0.1:8788';
const out = 'docs/screenshots';
fs.mkdirSync(out, { recursive: true });
const log = (...a: unknown[]) => console.log('[screens]', ...a);

async function shot(page: Page, name: string, fullPage = false) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage }).catch((e) => log('fail', name, String(e)));
  log('shot', name);
}

async function openHome(page: Page, url: string, name: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForSelector('[data-testid="practice"]', { timeout: 15000 });
  await page.fill('[data-testid="nickname"]', name).catch(() => {});
  await page.waitForTimeout(500);
}

async function modalShots(browser: any, url: string, suffix: string, width: number, height: number) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await openHome(page, url, 'Ava Stone');
  for (const [label, name] of [['Leaderboard', 'leaderboard'], ['How to play', 'how'], ['Settings', 'settings'], ['Account', 'account']] as const) {
    const btn = name === 'account' ? page.locator('.home-links .nav-account').first() : page.locator('.home-links .nav-btn', { hasText: label }).first();
    await btn.click().catch((e: Error) => log('click fail', label, String(e).slice(0, 100)));
    await page.waitForTimeout(700);
    await shot(page, `modal-${name}${suffix}`);
    if (name === 'leaderboard') {
      await page.locator('.board-tab', { hasText: 'ALL TIME' }).first().click().catch(() => {});
      await page.waitForTimeout(500);
      await shot(page, `modal-leaderboard-alltime${suffix}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
  await ctx.close();
}

async function lobbyShots(browser: any, url: string) {
  for (const [w, h, suffix] of [[1440, 900, '1440'], [390, 844, '390']] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await openHome(page, url, 'Host Star');
    await page.click('[data-testid="create-room"]');
    await page.waitForSelector('[data-testid="room-code"]', { timeout: 10000 });
    await page.waitForTimeout(900);
    await shot(page, `lobby-${suffix}`);
    // open the chat drawer on mobile
    if (w < 500) {
      const chatBtn = page.locator('.lobby-chat-fab, [data-testid="lobby-chat"]').first();
      if (await chatBtn.count()) { await chatBtn.click().catch(() => {}); await page.waitForTimeout(500); await shot(page, `lobby-${suffix}-chat`); }
    }
    await ctx.close();
  }
}

async function mobileGameShots(browser: any, fastUrl: string) {
  for (const [w, h] of [[390, 844], [360, 800], [320, 568]] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await openHome(page, fastUrl, 'Mobile Mia');
    await page.click('[data-testid="practice"]');
    await page.waitForSelector('[data-testid="greed-confirm"]', { timeout: 12000 });
    await page.waitForTimeout(120);
    await shot(page, `game-${w}-greed`);
    // lock immediately to stay ahead of the fast timer
    await page.locator('[data-testid="greed-25000"]').dispatchEvent('click').catch(() => {});
    await page.waitForTimeout(50);
    await page.locator('[data-testid="greed-confirm"]').dispatchEvent('click').catch(() => {});
    await page.waitForTimeout(120);
    await shot(page, `game-${w}-locked`);
    // chat drawer (if still in the same round)
    const chatBtn = page.locator('[data-testid="hud-chat"]').first();
    if (await chatBtn.isVisible().catch(() => false)) {
      await chatBtn.dispatchEvent('click').catch(() => {});
      await page.waitForTimeout(350);
      await shot(page, `game-${w}-chat`);
    }
    await ctx.close();
  }
}

async function main() {
  const browser = await chromium.launch();
  await modalShots(browser, prod, '-1440', 1440, 900);
  await modalShots(browser, prod, '-390', 390, 844);
  await lobbyShots(browser, prod);
  await mobileGameShots(browser, fast);
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
