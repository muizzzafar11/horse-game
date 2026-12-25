// Controlled local load test: runs N concurrent Practice matches (1 human
// socket client + 9 CPU players each) against an in-process server and
// reports concurrency, latency and memory measurements.
// Usage: npx tsx scripts/load-test.ts [--clients 20] [--waves 2] [--fast true]
export {};
import { io, type Socket } from 'socket.io-client';
import { buildServer } from '../src/server/index';
import { Rng } from '../src/engine/rng';
import { chooseBotAction } from '../src/bots/bot';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const CLIENTS = Number(arg('clients', '20'));
const WAVES = Number(arg('waves', '2'));
const FAST = arg('fast', 'true') !== 'false';

const pct = (arr: number[], p: number) => {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

interface Sample { connectMs: number; startMs: number; matchMs: number; actions: number; actionRtts: number[]; errors: number; }

async function runClient(url: string, idx: number): Promise<Sample> {
  const s: Sample = { connectMs: 0, startMs: 0, matchMs: 0, actions: 0, actionRtts: [], errors: 0 };
  const rng = new Rng(1000 + idx);
  const socket: Socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false });
  let state: any = null;
  let done = false;
  const waiters: (() => void)[] = [];
  const notify = () => { for (const w of waiters.splice(0)) w(); };
  socket.on('state', (v: any) => { state = v; if (v?.results) done = true; notify(); });
  socket.on('toast', (t: any) => { if (t?.kind === 'error') s.errors++; });
  const emit = (event: string, payload: any = {}) => socket.timeout(8000).emitWithAck(event, payload).catch(() => ({ ok: false, error: 'timeout' }));
  const waitFor = async (pred: () => boolean, ms: number) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, 30); waiters.push(() => { clearTimeout(t); resolve(); }); });
    }
  };
  try {
    const tConnect = Date.now();
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('connect_error', reject); });
    s.connectMs = Date.now() - tConnect;
    const tAuth = Date.now();
    const a = await emit('auth', { name: `Load ${idx + 1}` });
    if (!a?.ok) throw new Error('auth failed');
    await emit('profile.set', { name: `Load ${idx + 1}`, character: idx % 16 });
    const tStart = Date.now();
    const p = await emit('practice.start');
    if (!p?.ok) throw new Error('practice.start failed: ' + p?.error);
    s.startMs = tStart - tAuth;
    await waitFor(() => !!state && state.step !== 'results', 15000);

    const inFlight = new Set<string>();
    const timer = setInterval(() => {
      const st = state;
      if (!st || done || !st.you || st.you.submitted || !st.you.inputKind || st.step === 'reveal' || st.step === 'intro') return;
      const ik: string = st.you.inputKind;
      const key = `${st.round.roundNumber}:${st.step}:${ik}`;
      if (inFlight.has(key)) return;
      let action: any = null;
      if (ik === 'final') action = rng.chance(0.5) ? 'steal' : 'split';
      else action = chooseBotAction(st, st.you.id, 'strategic', rng);
      if (action === null || action === undefined) return;
      inFlight.add(key);
      const t0 = Date.now();
      void emit('match.action', { action }).then((res) => {
        if (res?.ok) { s.actions++; s.actionRtts.push(Date.now() - t0); } else { inFlight.delete(key); s.errors++; }
      });
    }, 25);
    try {
      await waitFor(() => done, 180000);
    } finally { clearInterval(timer); }
    s.matchMs = Date.now() - tStart;
  } catch (e) {
    s.errors++;
    console.error(`[client ${idx + 1}]`, (e as Error).message);
  } finally {
    socket.removeAllListeners();
    socket.disconnect();
  }
  return s;
}

async function main() {
  const server = await buildServer({
    port: 0, host: '127.0.0.1', databasePath: ':memory:', databaseUrl: '', publicUrl: 'http://127.0.0.1:0',
    allowedOrigins: '*', analyticsEnabled: false, quickFillWaitMs: 500, disconnectGraceMs: 1500,
    roomTtlMs: 60000, lobbyDisconnectGraceMs: 1000, roomMax: 1000, fastMatches: FAST,
  });
  const { url } = await server.listen();
  // Warm up JIT / DB once before measuring memory.
  await runClient(url, 0);
  const memBefore = process.memoryUsage();
  const waveReports: any[] = [];
  const all: Sample[] = [];
  for (let w = 0; w < WAVES; w++) {
    const t0 = Date.now();
    const samples = await Promise.all(Array.from({ length: CLIENTS }, (_, i) => runClient(url, w * 1000 + i + 1)));
    const wall = Date.now() - t0;
    all.push(...samples);
    waveReports.push({
      wave: w + 1,
      clients: CLIENTS,
      wallMs: wall,
      matchesCompleted: samples.filter((s) => s.matchMs > 0 && s.errors === 0).length,
      errors: samples.reduce((n, s) => n + s.errors, 0),
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
      heapMB: Math.round(process.memoryUsage().heapUsed / 1048576),
    });
    console.log(`wave ${w + 1}/${WAVES}: ${CLIENTS} concurrent matches in ${(wall / 1000).toFixed(1)}s | rss=${waveReports[w].rssMB}MB heap=${waveReports[w].heapMB}MB`);
  }
  const memAfter = process.memoryUsage();
  const rtts = all.flatMap((s) => s.actionRtts);
  const summary = {
    fastMatches: FAST,
    clientsPerWave: CLIENTS,
    waves: WAVES,
    totalMatches: CLIENTS * WAVES,
    totalHumanActions: rtts.length,
    actionsPerSecond: Number((rtts.length / (waveReports.reduce((n, r) => n + r.wallMs, 0) / 1000)).toFixed(1)),
    matchDurationMs: { p50: pct(all.map((s) => s.matchMs), 50), p95: pct(all.map((s) => s.matchMs), 95) },
    connectMs: { p50: pct(all.map((s) => s.connectMs), 50), p95: pct(all.map((s) => s.connectMs), 95) },
    actionRttMs: { p50: pct(rtts, 50), p95: pct(rtts, 95), p99: pct(rtts, 99), max: Math.max(0, ...rtts) },
    errors: all.reduce((n, s) => n + s.errors, 0),
    memoryMB: {
      rssBefore: Math.round(memBefore.rss / 1048576), rssAfter: Math.round(memAfter.rss / 1048576),
      heapBefore: Math.round(memBefore.heapUsed / 1048576), heapAfter: Math.round(memAfter.heapUsed / 1048576),
    },
    waveStats: waveReports,
  };
  console.log(JSON.stringify(summary, null, 2));
  await server.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
