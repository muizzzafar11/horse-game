// Quick visual QA helper: captures the homepage at the required viewports.
// Usage: npx tsx scripts/qa-shots.ts [url] [name]
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:8787';
const name = process.argv[3] || 'home';
const sizes: [number, number][] = [
  [1920, 1080], [1440, 900], [1366, 768], [1024, 768],
  [430, 932], [390, 844], [375, 812], [360, 800], [320, 568],
];

async function main() {
  const browser = await chromium.launch();
  for (const [w, h] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'networkidle' }).catch(() => {});
    await page.waitForTimeout(1400);
    const overflow = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth, iw: innerWidth, sh: document.documentElement.scrollHeight,
    }));
    console.log(`${w}x${h}`, JSON.stringify(overflow));
    await page.screenshot({ path: `docs/screenshots/${name}-${w}.png` });
    await ctx.close();
  }
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
