import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { openHome, uiAutoPlay } from './ui';
import { runScriptedMatch } from './sock';

const E2E_URL = process.env.E2E_URL || 'http://127.0.0.1:8790';

async function newPlayer(browser: { newContext: () => Promise<BrowserContext> }, name: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await openHome(page, name);
  return { ctx, page };
}

test('practice: full match against nine CPU players, results, share cards and play again', async ({ page }) => {
  test.setTimeout(220_000);
  await openHome(page, 'E2E Practice');
  await page.click('[data-testid="practice"]');
  await expect(page.locator('.game')).toBeVisible({ timeout: 15000 });

  expect(await uiAutoPlay(page, { final: 'steal' })).toBe('results');

  // Results screen content
  await expect(page.locator('.res-title')).toBeVisible();
  await expect(page.locator('.res-me-title')).not.toHaveText('');
  await expect(page.locator('.res-table .res-row')).toHaveCount(10);
  await expect(page.locator('.res-hero')).toContainText(/THE FINAL TWO/i);
  await expect(page.locator('.res-timeline .tl-item').first()).toBeVisible();

  // Profile + match persistence through the REST API
  const me = await page.evaluate(async () => {
    const token = localStorage.getItem('tn_token') || '';
    const res = await fetch('/api/me', { headers: { 'x-guest-token': token } });
    return res.json();
  });
  expect(me.ok).toBe(true);
  expect(me.profile.stats.matches).toBeGreaterThanOrEqual(1);
  expect(me.profile.stats.totalSecured).toBeGreaterThanOrEqual(0);

  // Share card canvas renders in all three formats
  const canvasSize = () => page.evaluate(() => {
    const c = document.querySelector('.share-canvas') as HTMLCanvasElement | null;
    return c ? { w: c.width, h: c.height, busy: !!document.querySelector('.share-rendering') } : null;
  });
  await expect(page.locator('.share-canvas')).toBeVisible();
  await page.waitForFunction(() => {
    const c = document.querySelector('.share-canvas') as HTMLCanvasElement | null;
    return !!c && c.width === 1080 && c.height === 1920 && !document.querySelector('.share-rendering');
  }, null, { timeout: 15000 });
  await page.click('[data-testid="format-square"]');
  await page.waitForFunction(() => {
    const c = document.querySelector('.share-canvas') as HTMLCanvasElement | null;
    return !!c && c.width === 1080 && c.height === 1080 && !document.querySelector('.share-rendering');
  }, null, { timeout: 15000 });
  await page.click('[data-testid="format-landscape"]');
  await page.waitForFunction(() => {
    const c = document.querySelector('.share-canvas') as HTMLCanvasElement | null;
    return !!c && c.width === 1200 && c.height === 630 && !document.querySelector('.share-rendering');
  }, null, { timeout: 15000 });
  // The canvas must have real painted pixels (not a blank frame)
  const painted = await page.evaluate(() => {
    const c = document.querySelector('.share-canvas') as HTMLCanvasElement;
    const ctx = c.getContext('2d')!;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let bright = 0;
    for (let i = 0; i < d.length; i += 4 * 997) if (d[i] + d[i + 1] + d[i + 2] > 300) bright++;
    return bright;
  });
  expect(painted).toBeGreaterThan(20);

  // Download produces a PNG file
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.click('[data-testid="download-card"]'),
  ]);
  expect(download.suggestedFilename()).toMatch(/^trust-nobody-.+-landscape\.png$/);

  // Play again starts a new match immediately
  await page.click('[data-testid="play-again"]');
  await expect(page.locator('.stage-card')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.results')).toHaveCount(0);
  void canvasSize;
});

test('private room: friend joins by invite link, bots fill, full match, then rematch returns to lobby', async ({ browser }) => {
  test.setTimeout(260_000);
  const { ctx: ctxA, page: host } = await newPlayer(browser, 'Host One');
  const { ctx: ctxB, page: guest } = await newPlayer(browser, 'Guest Two');

  await host.click('[data-testid="create-room"]');
  await expect(host.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 10000 });
  const code = (await host.locator('[data-testid="room-code"]').innerText()).replace(/\s+/g, '');
  expect(code).toMatch(/^[A-Z0-9]{6}$/);

  // Invitation link /r/CODE auto-joins the room after auth
  await guest.goto(`/r/${code}`);
  await expect(guest.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 12000 });
  expect((await guest.locator('[data-testid="room-code"]').innerText()).replace(/\s+/g, '')).toBe(code);
  // Ten seats: two humans + eight open seats that CPU players fill at start.
  await expect(host.locator('.lobby-seat')).toHaveCount(10);
  await expect(host.locator('.lobby-seat').filter({ hasText: 'Guest Two' })).toBeVisible();
  await expect(host.locator('[data-testid="start-match"]')).toBeEnabled();

  await host.click('[data-testid="start-match"]');
  const [rHost, rGuest] = await Promise.all([
    uiAutoPlay(host, { final: 'steal' }),
    uiAutoPlay(guest, { final: 'split' }),
  ]);
  expect(rHost).toBe('results');
  expect(rGuest).toBe('results');
  await expect(host.locator('.res-table .res-row')).toHaveCount(10);
  await expect(guest.locator('.res-mode-badge')).toContainText('PRIVATE ROOM');
  await expect(guest.locator('.res-cta')).toContainText('REMATCH');

  // Rematch: both return to the same lobby with the same room code
  await host.click('[data-testid="rematch"]');
  await expect(host.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 10000 });
  await expect(guest.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 10000 });
  await expect(host.locator('.lobby-seat')).toHaveCount(10);
  await expect(host.locator('.lobby-seat').filter({ hasText: 'Guest Two' })).toBeVisible();
  await expect(guest.locator('.lobby-seat').filter({ hasText: 'Host One' })).toBeVisible();
  expect((await host.locator('[data-testid="room-code"]').innerText()).replace(/\s+/g, '')).toBe(code);

  await ctxA.close();
  await ctxB.close();
});

test('quick play: two humans matchmake into one public match with eight CPU players', async ({ browser }) => {
  test.setTimeout(220_000);
  const { ctx: ctxA, page: a } = await newPlayer(browser, 'Quick One');
  const { ctx: ctxB, page: b } = await newPlayer(browser, 'Quick Two');

  await a.click('[data-testid="play-now"]');
  await b.click('[data-testid="play-now"]');
  await expect(a.locator('.game')).toBeVisible({ timeout: 20000 });
  await expect(b.locator('.game')).toBeVisible({ timeout: 20000 });

  const [ra, rb] = await Promise.all([uiAutoPlay(a, { final: 'steal' }), uiAutoPlay(b, { final: 'split' })]);
  expect(ra).toBe('results');
  expect(rb).toBe('results');
  await expect(a.locator('.res-mode-badge')).toContainText('QUICK PLAY');
  await expect(a.locator('.res-table .res-row')).toHaveCount(10);
  const tableText = await a.locator('.res-table').innerText();
  expect(tableText).toContain('Quick One');
  expect(tableText).toContain('Quick Two');
  // Only two humans: this match must not be marked ranked
  await expect(a.locator('.res-mode-badge')).not.toContainText('RANKED');
  await ctxA.close();
  await ctxB.close();
});

test('disconnect + reconnect: a dropped player is covered by the caretaker and sees results on return', async ({ browser }) => {
  test.setTimeout(260_000);
  const { ctx: ctxA, page: host } = await newPlayer(browser, 'Steady Host');
  const { ctx: ctxB, page: guest } = await newPlayer(browser, 'Drop Tester');

  await host.click('[data-testid="create-room"]');
  await expect(host.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 10000 });
  const code = (await host.locator('[data-testid="room-code"]').innerText()).replace(/\s+/g, '');
  await guest.goto(`/r/${code}`);
  await expect(guest.locator('[data-testid="room-code"]')).toBeVisible({ timeout: 12000 });
  await expect(host.locator('.lobby-seat').filter({ hasText: 'Drop Tester' })).toBeVisible();
  await host.click('[data-testid="start-match"]');
  await expect(guest.locator('.game')).toBeVisible({ timeout: 15000 });

  // Guest drops mid-match; after the grace period a caretaker bot takes the seat.
  await guest.waitForTimeout(400);
  await guest.close();

  expect(await uiAutoPlay(host, { final: 'steal' })).toBe('results');
  const standings = await host.locator('.res-table').innerText();
  expect(standings).toContain('Drop Tester');
  expect(standings).toContain('Steady Host');

  // The dropped player returns in the same browser context (same guest token) and gets the results.
  const guestBack = await ctxB.newPage();
  await guestBack.goto('/');
  await expect(guestBack.locator('.results')).toBeVisible({ timeout: 20000 });
  await expect(guestBack.locator('.res-title')).toBeVisible();
  await expect(guestBack.locator('.res-table .res-row')).toHaveCount(10);
  const name = await guestBack.locator('.res-me-name').innerText();
  expect(name).toContain('Drop Tester');

  await ctxA.close();
  await ctxB.close();
});

test('ten simulated human clients complete a private match (split + split final)', async () => {
  test.setTimeout(150_000);
  const { results } = await runScriptedMatch(E2E_URL, 'split-split');
  expect(results.humanCount).toBe(10);
  expect(results.botCount).toBe(0);
  expect(results.startingPool).toBe(1_000_000);
  expect(results.finalists).toHaveLength(2);
  expect(results.finalOutcome.aChoice).toBe('split');
  expect(results.finalOutcome.bChoice).toBe('split');
  expect(results.finalOutcome.burned).toBe(0);
  // Round 6 had no volunteer (everyone sent STAY), so only the $100,000 Sacrifice burn left the system.
  expect(results.burned).toBe(100_000);
  expect(results.finalOutcome.poolBefore).toBeGreaterThan(0);
  expect(results.players.map((p: any) => p.rank).sort((a: number, b: number) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // Secret objectives: every player has one, bonuses match achievements, and bonuses are minted by the house.
  const bonusSum = results.players.reduce((s: number, p: any) => s + p.bonus, 0);
  expect(results.minted).toBe(bonusSum);
  for (const p of results.players) {
    expect(p.objective.title).toBeTruthy();
    expect(typeof p.objective.achieved).toBe('boolean');
    expect(p.bonus).toBe(p.objective.achieved ? p.objective.reward : 0);
  }
  const finalists = results.players.filter((p: any) => p.finalist);
  expect(finalists).toHaveLength(2);
  for (const f of finalists) expect(f.finalDecision).toBe('split');
  const total = results.players.reduce((s: number, p: any) => s + p.secured + p.bonus, 0) + results.burned;
  expect(total).toBe(results.startingPool + results.minted);
  // Eliminations: two per Democracy round and the Final Judgment; nobody leaves in round 6.
  const byRound: Record<number, number> = {};
  for (const p of results.players) if (p.eliminatedRound) byRound[p.eliminatedRound] = (byRound[p.eliminatedRound] || 0) + 1;
  expect(byRound[3]).toBe(2);
  expect(byRound[5]).toBe(2);
  expect(byRound[6] ?? 0).toBe(0);
  expect(byRound[7]).toBe(2);
  expect(byRound[9]).toBe(2);
});

test('final showdown where both finalists steal burns the remaining prize (10 human clients)', async () => {
  test.setTimeout(150_000);
  const { results } = await runScriptedMatch(E2E_URL, 'steal-steal');
  expect(results.finalOutcome.aChoice).toBe('steal');
  expect(results.finalOutcome.bChoice).toBe('steal');
  expect(results.finalOutcome.poolBefore).toBeGreaterThan(0);
  expect(results.finalOutcome.burned).toBe(results.finalOutcome.poolBefore);
  // Final burn + the $100,000 Sacrifice burn (nobody volunteered).
  expect(results.burned).toBe(results.finalOutcome.poolBefore + 100_000);

  const finalists = results.players.filter((p: any) => p.finalist);
  expect(finalists).toHaveLength(2);
  for (const f of finalists) {
    expect(f.finalDecision).toBe('steal');
    expect(f.finalist).toBe(true);
  }
  const bonusSum = results.players.reduce((s: number, p: any) => s + p.bonus, 0);
  expect(results.minted).toBe(bonusSum);
  const total = results.players.reduce((s: number, p: any) => s + p.secured + p.bonus, 0) + results.burned;
  expect(total).toBe(results.startingPool + results.minted);
  // The burned pool is visible in the timeline, and objectives are revealed there.
  const timeline = results.timeline.map((t: any) => `${t.title} ${t.text}`).join(' | ');
  expect(timeline).toMatch(/burn/i);
  expect(results.timeline.some((t: any) => t.round === 'SECRET OBJECTIVES')).toBe(true);
});
