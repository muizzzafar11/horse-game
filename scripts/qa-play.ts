// Visual QA auto-player: plays one full Practice match in a real browser and
// captures screenshots of every stage. Use against a FAST_MATCHES server for a
// quick full-flow check; use a NORMAL server for glamour shots (finale/reveal).
// Usage: npx tsx scripts/qa-play.ts [url] [prefix] [width] [height] [split|steal] [normal]
import { chromium, type Page } from 'playwright';
import fs from 'node:fs';

const url = process.argv[2] || 'http://127.0.0.1:8788';
const prefix = process.argv[3] || 'qa';
const width = Number(process.argv[4] || 1440);
const height = Number(process.argv[5] || 900);
const finalChoice = (process.argv[6] || 'steal') as 'steal' | 'split' | 'flip';
const normal = process.argv[7] === 'normal';
const outDir = 'docs/screenshots';
fs.mkdirSync(outDir, { recursive: true });

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const log = (...a: unknown[]) => console.log(`[qa ${new Date().toISOString().slice(14, 23)}]`, ...a);

async function shot(page: Page, name: string, fullPage = false) {
  const p = `${outDir}/${prefix}-${name}.png`;
  await page.screenshot({ path: p, fullPage }).catch((e) => log('shot fail', name, String(e)));
  log('shot', p);
}
async function tap(page: Page, sel: string) {
  try { await page.locator(sel).first().dispatchEvent('click', undefined, { timeout: 800 }); return true; }
  catch { return false; }
}
async function isVisible(page: Page, sel: string) {
  return (await page.locator(sel).first().isVisible().catch(() => false));
}
async function hasText(page: Page, sel: string) {
  return (await page.locator(sel).count()) > 0;
}

async function playOnce(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => { errors.push(String(e)); log('PAGEERROR', String(e).slice(0, 300)); });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); log('CONSOLE ERROR', m.text().slice(0, 300)); } });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="practice"]', { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.fill('[data-testid="nickname"]', 'QA Tester').catch(() => {});
  await page.click('[data-testid="practice"]');
  await page.waitForSelector('.stage-card, .game-room', { timeout: 10000 }).catch(() => log('no game room yet'));

  const seen = new Set<string>();
  let revealCount = 0;
  let lastRevealKey = '';
  let done = false;
  const rivalChoice = finalChoice === 'flip' ? 'steal' : finalChoice;
  const myFinal = finalChoice === 'flip' ? 'split' : finalChoice;
  let firstStageShot = false;

  for (let iter = 0; iter < 6000 && !done; iter++) {
    if (await page.locator('.results').count()) { done = true; break; }

    // ---- finale overlay ----
    if (await page.locator('.finale').count()) {
      if (!seen.has('finale')) {
        seen.add('finale');
        if (normal) {
          await page.waitForTimeout(420); await shot(page, 'finale-pulse');
          await page.waitForTimeout(650); await shot(page, 'finale-flip');
          await page.waitForTimeout(900); await shot(page, 'finale-outcome');
        } else {
          await page.waitForTimeout(280); await shot(page, 'finale-early');
        }
      }
      await page.waitForTimeout(normal ? 250 : 100);
      continue;
    }

    // ---- reveal overlay ----
    if (await page.locator('.reveal-layer').count()) {
      const title = await page.locator('.reveal-layer .rv-title').first().innerText().catch(() => 'reveal');
      const roundTxt = await page.locator('.stage-rn').first().innerText().catch(() => '');
      const key = `${roundTxt}|${title}`;
      if (key !== lastRevealKey) {
        lastRevealKey = key;
        revealCount++;
        await page.waitForTimeout(normal ? 1800 : 300);
        await shot(page, `reveal-${revealCount}-${slug(title.replace(/\n/g, ' '))}`);
        if (normal) {
          // let the reveal play out so it does not bleed into the next stage shot
          await page.waitForTimeout(1200);
        }
      }
      await page.waitForTimeout(normal ? 250 : 100);
      continue;
    }

    // ---- decision stages ----
    if (!(await page.locator('.stage-card').count())) { await page.waitForTimeout(normal ? 150 : 60); continue; }
    const roundTxt = await page.locator('.stage-rn').first().innerText().catch(() => '');
    const stageTitle = await page.locator('.stage-title').first().innerText().catch(() => '');

    // greed
    if (await isVisible(page, '[data-testid="greed-confirm"]')) {
      if (!seen.has('greed')) {
        seen.add('greed');
        if (normal && !firstStageShot) { firstStageShot = true; await page.waitForTimeout(500); await shot(page, 'round-greed'); }
      }
      await tap(page, '[data-testid="greed-25000"]');
      await tap(page, '[data-testid="greed-confirm"]');
      await page.waitForTimeout(normal ? 300 : 70);
      if (normal) await shot(page, 'round-greed-locked').catch(() => {});
      continue;
    }
    // duo options (betrayal / sacrifice: first option STAY, betrayal second option STEAL)
    if ((await page.locator('.stage-card .duo-grid .option-btn').count()) > 0) {
      const kindKey = `duo-${roundTxt}`;
      if (!seen.has(kindKey)) {
        seen.add(kindKey);
        if (normal) { await page.waitForTimeout(450); await shot(page, `round-${slug(stageTitle)}`); }
      }
      const opts = page.locator('.stage-card .duo-grid .option-btn');
      const n = await opts.count();
      const pick = /betrayal/i.test(stageTitle) ? 1 : 0;
      await opts.nth(Math.min(pick, n - 1)).dispatchEvent('click').catch(() => {});
      await page.locator('.stage-card .confirm-row button.btn').first().dispatchEvent('click').catch(() => {});
      await page.waitForTimeout(normal ? 250 : 60);
      continue;
    }
    // auction / rebid
    if (await isVisible(page, '[data-testid="bid-confirm"]')) {
      if (!seen.has('auction')) {
        seen.add('auction');
        if (normal) { await page.waitForTimeout(450); await shot(page, 'round-auction'); }
      }
      const input = page.locator('[data-testid="bid-input"]');
      if (await input.count()) {
        const max = Number(await input.getAttribute('max') || 0);
        if (max >= 1000) await input.fill('1000').catch(() => {});
      }
      await tap(page, '[data-testid="bid-confirm"]');
      await page.waitForTimeout(normal ? 250 : 60);
      continue;
    }
    // votes
    if (await isVisible(page, '[data-testid="vote-confirm"]')) {
      const key = `vote-${roundTxt}-${stageTitle}`;
      if (!seen.has(key)) {
        seen.add(key);
        if (normal) { await page.waitForTimeout(450); await shot(page, `round-${slug(stageTitle)}-vote`); }
      }
      const chips = page.locator('.stage-card .vote-chip');
      if ((await chips.count()) > 0) {
        await chips.nth(0).dispatchEvent('click').catch(() => {});
        if (await page.locator('[data-testid="vote-confirm"]').isDisabled().catch(() => true)) {
          if ((await chips.count()) > 1) await chips.nth(1).dispatchEvent('click').catch(() => {});
        }
        await tap(page, '[data-testid="vote-confirm"]');
      }
      await page.waitForTimeout(normal ? 250 : 60);
      continue;
    }
    // final decision
    if (await page.locator('.final-choices').count()) {
      if (!seen.has('final-decision')) {
        seen.add('final-decision');
        if (normal) { await page.waitForTimeout(500); await shot(page, 'round-final-decision'); }
      }
      await tap(page, `.final-card.final-${myFinal}`);
      await page.waitForTimeout(normal ? 200 : 60);
      if (normal) await shot(page, 'round-final-confirm');
      await tap(page, '[data-testid="final-confirm"]');
      await page.waitForTimeout(normal ? 250 : 80);
      await tap(page, '[data-testid="final-confirm"]');
      await page.waitForTimeout(normal ? 300 : 80);
      continue;
    }
    await page.waitForTimeout(normal ? 150 : 60);
  }

  if (!done) { log('MATCH DID NOT FINISH within loop'); await shot(page, 'stuck'); return { finished: false, errors }; }

  // ---- results ----
  await page.waitForTimeout(1800);
  await shot(page, 'results');
  await shot(page, 'results-full', true);
  for (const f of ['story', 'square', 'landscape'] as const) {
    const btn = page.locator(`[data-testid="format-${f}"]`);
    if (await btn.count()) {
      await btn.click();
      await page.waitForTimeout(1100);
      const prev = page.locator('.share-preview');
      if (await prev.count()) await prev.screenshot({ path: `${outDir}/${prefix}-card-${f}.png` }).catch((e) => log('card shot fail', String(e)));
      else await shot(page, `card-${f}`);
    }
  }
  log('results title:', await page.locator('.res-title').first().innerText().catch(() => '?'));
  log('me title:', await page.locator('.res-me-title').first().innerText().catch(() => '?'));
  return { finished: true, errors };
}

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const res = await playOnce(page);
  log('DONE', JSON.stringify({ finished: res.finished, errors: res.errors.length }));
  if (res.errors.length) log('errors sample:', res.errors.slice(0, 8).join(' || '));
  await browser.close();
  process.exit(res.finished ? 0 : 2);
}
main().catch((e) => { console.error(e); process.exit(1); });
