import type { MatchResults, PlayerResult } from '../engine/types';
import { fmtMoney, fmtDuration, ordinal } from './util';

export type CardFormat = 'story' | 'square' | 'landscape';

export const CARD_FORMATS: Record<CardFormat, { w: number; h: number; label: string; hint: string }> = {
  story: { w: 1080, h: 1920, label: 'STORY', hint: '1080 × 1920' },
  square: { w: 1080, h: 1080, label: 'SQUARE', hint: '1080 × 1080' },
  landscape: { w: 1200, h: 630, label: 'LANDSCAPE', hint: '1200 × 630' },
};

const GOLD = '#F5C451', GOLD_BRIGHT = '#FFE49A', GOLD_DEEP = '#A97522';
const RED = '#FF4057', GREEN = '#35D69A', BLUE = '#629BFF', TEXT = '#F5F5F7', MUTED = '#9CA6B8';
const DISPLAY = '"Bebas Neue", "Arial Narrow", Impact, sans-serif';
const SERIF = '"Playfair Display", Georgia, "Times New Roman", serif';
const BODY = 'Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export interface CardData {
  results: MatchResults;
  me: PlayerResult;
  url: string;
  qr: string;
  charImg: HTMLImageElement | null;
}

let fontsPromise: Promise<void> | null = null;
function ensureFonts(): Promise<void> {
  if (fontsPromise) return fontsPromise;
  fontsPromise = (async () => {
    try {
      const f = (document as any).fonts;
      if (!f) return;
      await Promise.all([
        f.load('400 100px "Bebas Neue"'),
        f.load('700 100px "Bebas Neue"'),
        f.load('italic 600 40px "Playfair Display"'),
        f.load('600 40px "Inter"'),
        f.load('400 30px "Inter"'),
        f.load('700 30px "Inter"'),
        f.load('800 30px "Inter"'),
      ]);
      await f.ready;
    } catch { /* fall back to system fonts */ }
  })();
  return fontsPromise;
}

function loadImg(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Serialize the rendered character SVG (pure vector, inline presentation attributes) for canvas drawing.
export function characterToDataUrl(characterId: number): Promise<HTMLImageElement | null> {
  try {
    const svg = document.querySelector('#share-char svg');
    if (!svg) return Promise.resolve(null);
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', '360');
    clone.setAttribute('height', '420');
    clone.removeAttribute('class');
    clone.querySelectorAll('[class]').forEach((el) => el.removeAttribute('class'));
    const xml = new XMLSerializer().serializeToString(clone);
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    return loadImg(url);
  } catch {
    return Promise.resolve(null);
  }
}

export async function makeQrDataUrl(text: string): Promise<string> {
  try {
    const QR = await import('qrcode');
    const toDataURL = (QR as any).toDataURL || (QR as any).default?.toDataURL;
    if (!toDataURL) return '';
    return await toDataURL(text, { margin: 1, width: 420, color: { dark: '#080A0F', light: '#F5F5F7' } });
  } catch { return ''; }
}

// ---------- canvas drawing helpers ----------
function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function goldFill(ctx: CanvasRenderingContext2D, y0: number, y1: number): CanvasGradient {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, GOLD_BRIGHT);
  g.addColorStop(0.45, GOLD);
  g.addColorStop(1, '#D29A33');
  return g;
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines = 4): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? cur + ' ' + w : w;
    if (ctx.measureText(test).width <= maxW || !cur) { cur = test; }
    else { lines.push(cur); cur = w; if (lines.length === maxLines) break; }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length + 2) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s+\S*$/, '') + '…';
  }
  return lines;
}

function drawBackground(ctx: CanvasRenderingContext2D, W: number, H: number) {
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#0B0E16');
  g.addColorStop(0.5, '#10141D');
  g.addColorStop(1, '#07090D');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  let rg = ctx.createRadialGradient(W * 0.82, H * 0.1, 0, W * 0.82, H * 0.1, Math.max(W, H) * 0.75);
  rg.addColorStop(0, 'rgba(245,196,81,0.22)');
  rg.addColorStop(0.45, 'rgba(245,196,81,0.06)');
  rg.addColorStop(1, 'rgba(245,196,81,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);

  rg = ctx.createRadialGradient(W * 0.08, H * 0.95, 0, W * 0.08, H * 0.95, Math.max(W, H) * 0.6);
  rg.addColorStop(0, 'rgba(255,64,87,0.14)');
  rg.addColorStop(1, 'rgba(255,64,87,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, W, H);

  // vault dial rings
  const cx = W * 0.86, cy = H * 0.16, R = Math.min(W, H) * 0.62;
  ctx.save();
  ctx.strokeStyle = 'rgba(245,196,81,0.12)';
  ctx.lineWidth = 2;
  [0.5, 0.66, 0.82, 1].forEach((k) => { ctx.beginPath(); ctx.arc(cx, cy, R * k, 0, Math.PI * 2); ctx.stroke(); });
  ctx.lineWidth = 3;
  ctx.setLineDash([4, 18]);
  ctx.beginPath(); ctx.arc(cx, cy, R * 0.74, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();

  // inner frame
  const m = 26;
  rr(ctx, m, m, W - m * 2, H - m * 2, 26);
  ctx.strokeStyle = 'rgba(245,196,81,0.42)';
  ctx.lineWidth = 2;
  ctx.stroke();
  rr(ctx, m + 10, m + 10, W - (m + 10) * 2, H - (m + 10) * 2, 18);
  ctx.strokeStyle = 'rgba(245,196,81,0.12)';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawEmblem(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  const r = size / 2;
  const cx = x + r, cy = y + r;
  const grad = ctx.createLinearGradient(0, y, 0, y + size);
  grad.addColorStop(0, GOLD_BRIGHT);
  grad.addColorStop(0.5, GOLD);
  grad.addColorStop(1, GOLD_DEEP);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, y + size * 0.02);
  ctx.lineTo(x + size * 0.88, y + size * 0.16);
  ctx.lineTo(x + size * 0.88, cy + size * 0.05);
  ctx.quadraticCurveTo(x + size * 0.86, y + size * 0.82, cx, y + size * 0.98);
  ctx.quadraticCurveTo(x + size * 0.14, y + size * 0.82, x + size * 0.12, cy + size * 0.05);
  ctx.lineTo(x + size * 0.12, y + size * 0.16);
  ctx.closePath();
  ctx.fillStyle = '#0C1018';
  ctx.fill();
  ctx.strokeStyle = grad;
  ctx.lineWidth = Math.max(2, size * 0.055);
  ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy - size * 0.02, size * 0.24, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.arc(cx, cy - size * 0.08, size * 0.075, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx, cy - size * 0.05);
  ctx.lineTo(cx - size * 0.055, cy + size * 0.17);
  ctx.lineTo(cx + size * 0.055, cy + size * 0.17);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

function drawWordmark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, align: 'left' | 'center' | 'right' = 'left') {
  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.font = `400 ${size}px ${DISPLAY}`;
  const w1 = ctx.measureText('TRUST ').width;
  const w2 = ctx.measureText('NOBODY').width;
  const total = w1 + w2;
  const startX = align === 'left' ? x : align === 'center' ? x - total / 2 : x - total;
  ctx.fillStyle = TEXT;
  ctx.fillText('TRUST ', startX, y);
  ctx.fillStyle = goldFill(ctx, y - size * 0.8, y);
  ctx.fillText('NOBODY', startX + w1, y);
  ctx.restore();
  return total;
}

function drawBrandRow(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  drawEmblem(ctx, x, y, size);
  drawWordmark(ctx, x + size * 1.28, y + size * 0.74, size * 0.82);
}

function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, font: string, color: string | CanvasGradient, align: CanvasTextAlign = 'left', maxW?: number) {
  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color as any;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  if (maxW) {
    let size = parseFloat(font.match(/(\d+(\.\d+)?)px/)?.[1] || '24');
    const fam = font.replace(/^\d+\s+\d+(\.\d+)?px\s+/, '');
    while (ctx.measureText(text).width > maxW && size > 10) {
      size -= 2;
      ctx.font = `${fam.startsWith('italic') ? 'italic ' : ''}${font.match(/^(\d+)\s/)?.[1] || '600'} ${size}px ${fam.replace(/^italic\s+/, '')}`;
    }
  }
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawCharacter(ctx: CanvasRenderingContext2D, img: HTMLImageElement | null, cx: number, top: number, height: number, winner: boolean) {
  const aspect = 120 / 140;
  const w = height * aspect;
  const glowR = height * 0.62;
  const rg = ctx.createRadialGradient(cx, top + height * 0.45, 0, cx, top + height * 0.45, glowR);
  rg.addColorStop(0, winner ? 'rgba(245,196,81,0.42)' : 'rgba(98,155,255,0.22)');
  rg.addColorStop(0.55, winner ? 'rgba(245,196,81,0.12)' : 'rgba(98,155,255,0.05)');
  rg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rg;
  ctx.fillRect(cx - glowR, top - glowR * 0.25, glowR * 2, glowR * 2);
  // platform
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath(); ctx.ellipse(cx, top + height * 0.99, w * 0.46, height * 0.045, 0, 0, Math.PI * 2); ctx.fill();
  const pg = ctx.createLinearGradient(cx - w * 0.5, 0, cx + w * 0.5, 0);
  pg.addColorStop(0, 'rgba(169,117,34,0.0)');
  pg.addColorStop(0.5, winner ? 'rgba(245,196,81,0.9)' : 'rgba(98,155,255,0.7)');
  pg.addColorStop(1, 'rgba(169,117,34,0.0)');
  ctx.strokeStyle = pg;
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.ellipse(cx, top + height * 0.99, w * 0.48, height * 0.05, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  if (img) {
    ctx.drawImage(img, cx - w / 2, top, w, height);
  } else {
    ctx.save();
    ctx.fillStyle = '#191F2B';
    rr(ctx, cx - w / 2, top + height * 0.08, w, height * 0.84, 28); ctx.fill();
    ctx.strokeStyle = 'rgba(245,196,81,0.4)'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = GOLD;
    ctx.font = `400 ${height * 0.36}px ${DISPLAY}`;
    ctx.textAlign = 'center';
    ctx.fillText('?', cx, top + height * 0.62);
    ctx.restore();
  }
}

function drawQr(ctx: CanvasRenderingContext2D, img: HTMLImageElement | null, x: number, y: number, size: number) {
  ctx.save();
  rr(ctx, x, y, size, size, size * 0.08);
  ctx.fillStyle = '#F5F5F7';
  ctx.fill();
  if (img) {
    const pad = size * 0.06;
    ctx.drawImage(img, x + pad, y + pad, size - pad * 2, size - pad * 2);
  } else {
    drawEmblem(ctx, x + size * 0.22, y + size * 0.22, size * 0.56);
  }
  ctx.restore();
}

function drawStatBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, value: string, label: string, tone: 'gold' | 'red' | 'green' | 'blue' | 'plain' = 'gold') {
  ctx.save();
  rr(ctx, x, y, w, h, 18);
  ctx.fillStyle = 'rgba(25,31,43,0.88)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(245,196,81,0.24)';
  ctx.lineWidth = 2;
  ctx.stroke();
  const col = tone === 'red' ? RED : tone === 'green' ? GREEN : tone === 'blue' ? BLUE : tone === 'plain' ? TEXT : GOLD;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = col;
  ctx.font = `400 ${Math.round(h * 0.47)}px ${DISPLAY}`;
  ctx.fillText(value, x + w / 2, y + h * 0.58);
  ctx.fillStyle = MUTED;
  ctx.font = `600 ${Math.round(h * 0.155)}px ${BODY}`;
  ctx.fillText(label.toUpperCase(), x + w / 2, y + h * 0.83);
  ctx.restore();
}

function statValues(r: MatchResults, me: PlayerResult) {
  return {
    rank: ordinal(me.rank),
    rounds: String(me.roundsSurvived),
    betrayals: String(me.betrayalsSucceeded),
    votes: String(me.votesReceived),
    coop: String(me.cooperative),
    finalist: me.finalist ? 'YES' : 'NO',
  };
}

// ---------- card renderers ----------
async function renderStory(canvas: HTMLCanvasElement, d: CardData) {
  const { w: W, h: H } = CARD_FORMATS.story;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const { results, me } = d;
  const winner = results.winnerId === me.id;
  drawBackground(ctx, W, H);
  drawBrandRow(ctx, 76, 72, 70);
  drawText(ctx, `MATCH RESULT · ${results.practice ? 'PRACTICE' : results.ranked ? 'RANKED' : results.mode.toUpperCase()}`, W - 78, 122, `700 24px ${BODY}`, MUTED, 'right');

  // personality
  drawText(ctx, winner ? 'THE TABLE CALLS YOU' : 'THE TABLE CALLS YOU', W / 2, 286, `700 26px ${BODY}`, GOLD, 'center');
  ctx.save();
  ctx.font = `400 156px ${DISPLAY}`;
  let titleSize = 156;
  let lines = wrapLines(ctx, me.personality.title.toUpperCase(), 900, 2);
  while (titleSize > 96 && lines.some((l) => { ctx.font = `400 ${titleSize}px ${DISPLAY}`; return ctx.measureText(l).width > 900; })) {
    titleSize -= 8;
    ctx.font = `400 ${titleSize}px ${DISPLAY}`;
    lines = wrapLines(ctx, me.personality.title.toUpperCase(), 900, 2);
  }
  ctx.font = `400 ${titleSize}px ${DISPLAY}`;
  ctx.textAlign = 'center';
  lines.forEach((line, i) => {
    const ly = 420 + i * titleSize * 0.94;
    ctx.fillStyle = goldFill(ctx, ly - titleSize * 0.82, ly);
    ctx.shadowColor = 'rgba(245,196,81,0.35)';
    ctx.shadowBlur = 28;
    ctx.fillText(line, W / 2, ly);
    ctx.shadowBlur = 0;
  });
  ctx.restore();
  const titleBottom = 420 + (lines.length - 1) * titleSize * 0.94;

  // character
  const charTop = titleBottom + 30;
  const charHeight = Math.min(600, 1630 - 250 - charTop);
  drawCharacter(ctx, d.charImg, W / 2, charTop, charHeight, winner);

  // name + rank
  const nameY = charTop + charHeight + 58;
  drawText(ctx, `${me.name.toUpperCase()}  ·  ${ordinal(me.rank).toUpperCase()} PLACE`, W / 2, nameY, `700 38px ${BODY}`, TEXT, 'center', 900);
  if (winner) {
    const tw = 172;
    ctx.save();
    rr(ctx, W / 2 - tw / 2, nameY + 22, tw, 44, 22);
    ctx.fillStyle = 'rgba(245,196,81,0.16)';
    ctx.fill(); ctx.strokeStyle = GOLD; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = GOLD; ctx.font = `700 22px ${BODY}`; ctx.textAlign = 'center';
    ctx.fillText('★ WINNER ★', W / 2, nameY + 52);
    ctx.restore();
  }
  // earnings
  drawText(ctx, 'SECURED EARNINGS', W / 2, nameY + 108, `700 24px ${BODY}`, MUTED, 'center');
  const earnY = nameY + 232;
  ctx.save();
  ctx.font = `400 148px ${DISPLAY}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = goldFill(ctx, earnY - 130, earnY);
  ctx.shadowColor = 'rgba(245,196,81,0.4)';
  ctx.shadowBlur = 30;
  ctx.fillText(fmtMoney(me.secured), W / 2, earnY);
  ctx.restore();

  // sentence
  ctx.save();
  ctx.font = `italic 600 36px ${SERIF}`;
  ctx.fillStyle = '#E7EBF2';
  ctx.textAlign = 'center';
  const sLines = wrapLines(ctx, `“${me.personality.sentence}”`, 880, 2);
  sLines.forEach((l, i) => ctx.fillText(l, W / 2, earnY + 62 + i * 46));
  ctx.restore();

  // stats
  const sv = statValues(results, me);
  const boxY = earnY + 132;
  const bw = (W - 76 * 2 - 3 * 16) / 4;
  drawStatBox(ctx, 76, boxY, bw, 112, sv.rank, 'Final rank', 'gold');
  drawStatBox(ctx, 76 + (bw + 16), boxY, bw, 112, sv.rounds, 'Rounds survived', 'plain');
  drawStatBox(ctx, 76 + (bw + 16) * 2, boxY, bw, 112, sv.betrayals, 'Betrayals', 'red');
  drawStatBox(ctx, 76 + (bw + 16) * 3, boxY, bw, 112, sv.votes, 'Votes received', 'blue');

  // footer QR
  const fy = H - 270;
  drawQr(ctx, await loadImg(d.qr), 76, fy, 172);
  drawText(ctx, 'Think you can do better?', 286, fy + 46, `800 40px ${BODY}`, TEXT);
  ctx.save();
  ctx.font = `600 27px ${BODY}`;
  ctx.fillStyle = MUTED;
  let u = d.url.replace(/^https?:\/\//, '');
  if (ctx.measureText(u).width > 700) u = u.slice(0, 42) + '…';
  ctx.fillText('Scan to play · ' + u, 286, fy + 92);
  ctx.fillStyle = goldFill(ctx, fy + 108, fy + 160);
  ctx.font = `400 46px ${DISPLAY}`;
  ctx.fillText('10 PLAYERS · $1,000,000 · ONE FINAL DECISION', 286, fy + 152);
  ctx.fillStyle = MUTED;
  ctx.font = `500 21px ${BODY}`;
  ctx.fillText('All money is fictional. No real-money gambling.', 76, H - 58);
  ctx.restore();
}

async function renderSquare(canvas: HTMLCanvasElement, d: CardData) {
  const { w: W, h: H } = CARD_FORMATS.square;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const { results, me } = d;
  const winner = results.winnerId === me.id;
  drawBackground(ctx, W, H);
  drawBrandRow(ctx, 68, 62, 58);
  drawText(ctx, `MATCH RESULT · ${results.practice ? 'PRACTICE' : results.ranked ? 'RANKED' : results.mode.toUpperCase()}`, W - 70, 104, `700 21px ${BODY}`, MUTED, 'right');

  // character right
  drawCharacter(ctx, d.charImg, 802, 132, 540, winner);

  // left column
  const x = 68;
  drawText(ctx, 'THE TABLE CALLS YOU', x, 208, `700 22px ${BODY}`, GOLD);
  ctx.save();
  let size = 104;
  ctx.font = `400 ${size}px ${DISPLAY}`;
  let lines = wrapLines(ctx, me.personality.title.toUpperCase(), 610, 2);
  while (size > 62 && lines.some((l) => { ctx.font = `400 ${size}px ${DISPLAY}`; return ctx.measureText(l).width > 610; })) {
    size -= 6;
    ctx.font = `400 ${size}px ${DISPLAY}`;
    lines = wrapLines(ctx, me.personality.title.toUpperCase(), 610, 2);
  }
  lines.forEach((line, i) => {
    const ly = 302 + i * size * 0.93;
    ctx.font = `400 ${size}px ${DISPLAY}`;
    ctx.fillStyle = goldFill(ctx, ly - size * 0.82, ly);
    ctx.fillText(line, x, ly);
  });
  ctx.restore();
  const titleBottom = 302 + (lines.length - 1) * size * 0.93;
  drawText(ctx, `${me.name.toUpperCase()}  ·  ${ordinal(me.rank).toUpperCase()} PLACE${winner ? '  ·  ★ WINNER' : ''}`, x, titleBottom + 42, `700 26px ${BODY}`, TEXT, 'left', 600);
  drawText(ctx, 'SECURED EARNINGS', x, titleBottom + 86, `700 20px ${BODY}`, MUTED);
  ctx.save();
  ctx.font = `400 104px ${DISPLAY}`;
  ctx.fillStyle = goldFill(ctx, titleBottom + 78, titleBottom + 190);
  ctx.fillText(fmtMoney(me.secured), x, titleBottom + 180);
  ctx.restore();
  ctx.save();
  ctx.font = `italic 600 24px ${SERIF}`;
  ctx.fillStyle = '#E7EBF2';
  const sl = wrapLines(ctx, `“${me.personality.sentence}”`, 590, 3);
  sl.forEach((l, i) => ctx.fillText(l, x, titleBottom + 226 + i * 31));
  ctx.restore();

  // stat row
  const sv = statValues(results, me);
  const bw = (W - 68 * 2 - 3 * 14) / 4;
  const by = 762;
  drawStatBox(ctx, 68, by, bw, 96, sv.rank, 'Final rank', 'gold');
  drawStatBox(ctx, 68 + (bw + 14), by, bw, 96, sv.rounds, 'Rounds survived', 'plain');
  drawStatBox(ctx, 68 + (bw + 14) * 2, by, bw, 96, sv.betrayals, 'Betrayals', 'red');
  drawStatBox(ctx, 68 + (bw + 14) * 3, by, bw, 96, sv.votes, 'Votes received', 'blue');

  // footer
  const qs = 142, qy = H - qs - 58;
  drawQr(ctx, await loadImg(d.qr), 68, qy, qs);
  drawText(ctx, 'Think you can do better?', 234, qy + 40, `800 31px ${BODY}`, TEXT, 'left', 760);
  ctx.save();
  ctx.font = `600 24px ${BODY}`;
  ctx.fillStyle = MUTED;
  let u = d.url.replace(/^https?:\/\//, '');
  if (ctx.measureText(u).width > 700) u = u.slice(0, 44) + '…';
  ctx.fillText('Scan to play · ' + u, 234, qy + 78);
  ctx.fillStyle = goldFill(ctx, qy + 92, qy + 138);
  ctx.font = `400 38px ${DISPLAY}`;
  ctx.fillText('10 PLAYERS · $1,000,000 · ONE FINAL DECISION', 234, qy + 128);
  ctx.fillStyle = MUTED;
  ctx.font = `500 18px ${BODY}`;
  ctx.fillText('All money is fictional.', 234, qy + 154 > H - 46 ? H - 46 : qy + 150);
  ctx.restore();
}

async function renderLandscape(canvas: HTMLCanvasElement, d: CardData) {
  const { w: W, h: H } = CARD_FORMATS.landscape;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  const { results, me } = d;
  const winner = results.winnerId === me.id;
  drawBackground(ctx, W, H);
  drawBrandRow(ctx, 58, 48, 50);
  drawText(ctx, `MATCH RESULT · ${results.practice ? 'PRACTICE' : results.ranked ? 'RANKED' : results.mode.toUpperCase()}`, W - 60, 86, `700 18px ${BODY}`, MUTED, 'right');

  // left column
  const x = 60;
  drawText(ctx, 'THE TABLE CALLS YOU', x, 152, `700 19px ${BODY}`, GOLD);
  ctx.save();
  let size = 86;
  ctx.font = `400 ${size}px ${DISPLAY}`;
  let lines = wrapLines(ctx, me.personality.title.toUpperCase(), 600, 2);
  while (size > 54 && lines.some((l) => { ctx.font = `400 ${size}px ${DISPLAY}`; return ctx.measureText(l).width > 600; })) {
    size -= 5;
    ctx.font = `400 ${size}px ${DISPLAY}`;
    lines = wrapLines(ctx, me.personality.title.toUpperCase(), 600, 2);
  }
  lines.forEach((line, i) => {
    const ly = 234 + i * size * 0.93;
    ctx.font = `400 ${size}px ${DISPLAY}`;
    ctx.fillStyle = goldFill(ctx, ly - size * 0.82, ly);
    ctx.fillText(line, x, ly);
  });
  ctx.restore();
  const tb = 234 + (lines.length - 1) * size * 0.93;
  drawText(ctx, `${me.name.toUpperCase()}  ·  ${ordinal(me.rank).toUpperCase()} PLACE${winner ? '  ·  ★ WINNER' : ''}`, x, tb + 38, `700 23px ${BODY}`, TEXT, 'left', 600);
  ctx.save();
  ctx.font = `italic 600 22px ${SERIF}`;
  ctx.fillStyle = '#E7EBF2';
  const sl = wrapLines(ctx, `“${me.personality.sentence}”`, 600, 2);
  sl.forEach((l, i) => ctx.fillText(l, x, tb + 76 + i * 29));
  ctx.restore();
  const eb = H - 58;
  drawText(ctx, 'SECURED EARNINGS', x, eb - 92, `700 17px ${BODY}`, MUTED);
  ctx.save();
  ctx.font = `400 84px ${DISPLAY}`;
  ctx.fillStyle = goldFill(ctx, eb - 102, eb);
  ctx.fillText(fmtMoney(me.secured), x, eb);

  // character
  drawCharacter(ctx, d.charImg, 760, 86, 440, winner);

  // right column: QR + mini stats
  const qx = 964, qy = 112, qs = 150;
  drawQr(ctx, await loadImg(d.qr), qx, qy, qs);
  drawText(ctx, 'SCAN TO PLAY', qx + qs / 2, qy + qs + 34, `800 19px ${BODY}`, GOLD, 'center');
  ctx.save();
  ctx.font = `500 18px ${BODY}`;
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'center';
  const url = d.url.replace(/^https?:\/\//, '');
  const chunks: string[] = [];
  let cur = '';
  for (const ch of url) { if (ctx.measureText(cur + ch).width > 176) { chunks.push(cur); cur = ch; } else cur += ch; }
  if (cur) chunks.push(cur);
  chunks.slice(0, 2).forEach((c, i) => ctx.fillText(c, qx + qs / 2, qy + qs + 62 + i * 22));
  ctx.restore();
  const sv = statValues(results, me);
  const rows: [string, string][] = [['Rank', sv.rank], ['Rounds survived', sv.rounds], ['Betrayals', sv.betrayals], ['Votes received', sv.votes]];
  rows.forEach(([label, val], i) => {
    const ry = 396 + i * 42;
    ctx.save();
    ctx.font = `600 18px ${BODY}`; ctx.fillStyle = MUTED; ctx.fillText(label, 962, ry);
    ctx.font = `400 30px ${DISPLAY}`; ctx.fillStyle = GOLD; ctx.textAlign = 'right'; ctx.fillText(val, W - 62, ry + 2);
    ctx.restore();
    ctx.strokeStyle = 'rgba(245,196,81,0.14)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(962, ry + 12); ctx.lineTo(W - 62, ry + 12); ctx.stroke();
  });
  drawText(ctx, 'All money is fictional. No real-money gambling.', 60, H - 20, `500 15px ${BODY}`, MUTED);
}

export async function renderShareCard(canvas: HTMLCanvasElement, format: CardFormat, data: CardData): Promise<void> {
  await ensureFonts();
  if (format === 'square') await renderSquare(canvas, data);
  else if (format === 'landscape') await renderLandscape(canvas, data);
  else await renderStory(canvas, data);
}

export async function downloadCanvas(canvas: HTMLCanvasElement, filename: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) { resolve(false); return; }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve(true);
      }, 'image/png');
    } catch { resolve(false); }
  });
}

export async function shareCanvasNative(canvas: HTMLCanvasElement, title: string, text: string): Promise<'shared' | 'unsupported' | 'cancelled'> {
  try {
    const nav = navigator as any;
    if (!nav.share || !nav.canShare) return 'unsupported';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
    if (!blob) return 'unsupported';
    const file = new File([blob], 'trust-nobody-result.png', { type: 'image/png' });
    if (!nav.canShare({ files: [file] })) return 'unsupported';
    await nav.share({ files: [file], title, text });
    return 'shared';
  } catch (err: any) {
    if (err && err.name === 'AbortError') return 'cancelled';
    return 'unsupported';
  }
}

export { fmtDuration };
