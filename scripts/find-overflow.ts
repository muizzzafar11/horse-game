// Finds elements that cause horizontal overflow at a small viewport.
// Usage: npx tsx scripts/find-overflow.ts [url] [width] [height]
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:8787';
const w = Number(process.argv[3] || 320);
const h = Number(process.argv[4] || 568);

async function main() {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);
  const out = await page.evaluate(() => {
    const vw = innerWidth;
    const res: { sel: string; left: number; right: number; w: number }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 0.5 || r.left < -0.5) {
        const cls = typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 3).join('.') : '';
        res.push({ sel: `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}`, left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width) });
      }
    }
    return { sw: document.documentElement.scrollWidth, vw, res: res.filter((r) => !r.sel.startsWith('svg') && !r.sel.startsWith('path') && !r.sel.startsWith('g')).slice(0, 25) };
  });
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
