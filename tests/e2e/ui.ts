// Browser helpers for Playwright E2E tests.
import type { Page } from '@playwright/test';

export async function openHome(page: Page, name: string) {
  await page.goto('/');
  await page.waitForSelector('[data-testid="practice"]', { timeout: 15000 });
  await page.fill('[data-testid="nickname"]', name);
  await page.waitForTimeout(300); // debounce profile sync
}

async function tap(page: Page, sel: string): Promise<boolean> {
  if (page.isClosed()) return false;
  try { await page.locator(sel).first().dispatchEvent('click', undefined, { timeout: 800 }); return true; }
  catch { return false; }
}

// Plays the local player's seat using the real UI controls until the results
// screen appears. Works with the fast round timers of the E2E server.
export async function uiAutoPlay(
  page: Page,
  opts: { final?: 'steal' | 'split'; maxMs?: number } = {},
): Promise<'results' | 'closed' | 'timeout'> {
  const final = opts.final || 'steal';
  const t0 = Date.now();
  const maxMs = opts.maxMs ?? 160000;
  let lastActionAt = 0;

  while (Date.now() - t0 < maxMs) {
    if (page.isClosed()) return 'closed';
    try {
      if ((await page.locator('.results').count()) > 0) return 'results';
      if ((await page.locator('.reveal-layer, .finale').count()) > 0) { await page.waitForTimeout(90); continue; }
      if ((await page.locator('.stage-card').count()) === 0) { await page.waitForTimeout(70); continue; }

      if (await page.locator('[data-testid="greed-confirm"]').isVisible().catch(() => false)) {
        await tap(page, '[data-testid="greed-25000"]');
        await page.waitForTimeout(45);
        await tap(page, '[data-testid="greed-confirm"]');
        await page.waitForTimeout(110);
        continue;
      }
      const duo = page.locator('.stage-card .duo-grid .option-btn');
      if ((await duo.count()) > 0) {
        const title = await page.locator('.stage-title').first().innerText().catch(() => '');
        const pick = /betrayal/i.test(title) ? 1 : 0;
        await duo.nth(pick).dispatchEvent('click').catch(() => {});
        await page.waitForTimeout(45);
        await page.locator('.stage-card .confirm-row button.btn').first().dispatchEvent('click').catch(() => {});
        await page.waitForTimeout(110);
        continue;
      }
      if (await page.locator('[data-testid="bid-confirm"]').isVisible().catch(() => false)) {
        const input = page.locator('[data-testid="bid-input"]');
        if ((await input.count()) > 0) {
          const max = Number(await input.getAttribute('max') || 0);
          if (max >= 1000) await input.fill('1000').catch(() => {});
        }
        await tap(page, '[data-testid="bid-confirm"]');
        await page.waitForTimeout(110);
        continue;
      }
      if (await page.locator('[data-testid="vote-confirm"]').isVisible().catch(() => false)) {
        const chips = page.locator('.stage-card .vote-chip');
        if ((await chips.count()) > 0) {
          await chips.nth(0).dispatchEvent('click').catch(() => {});
          await page.waitForTimeout(45);
          if (await page.locator('[data-testid="vote-confirm"]').isDisabled().catch(() => true)) {
            if ((await chips.count()) > 1) await chips.nth(1).dispatchEvent('click').catch(() => {});
            await page.waitForTimeout(45);
          }
          await tap(page, '[data-testid="vote-confirm"]');
        }
        await page.waitForTimeout(110);
        continue;
      }
      if ((await page.locator('.final-choices').count()) > 0) {
        await tap(page, `.final-card.final-${final}`);
        await page.waitForTimeout(60);
        await tap(page, '[data-testid="final-confirm"]');
        await page.waitForTimeout(90);
        await tap(page, '[data-testid="final-confirm"]');
        await page.waitForTimeout(110);
        continue;
      }
      // No control visible yet (intro, locking, discussion); wait briefly.
      if (Date.now() - lastActionAt > 1500) lastActionAt = Date.now();
    } catch { /* page re-rendering */ }
    await page.waitForTimeout(80);
  }
  return 'timeout';
}
