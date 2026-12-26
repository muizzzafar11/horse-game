import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import crypto from 'node:crypto';
import { Server as IOServer } from 'socket.io';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RoomManager, loadConfig, sanitizeText } from './rooms';
import type { ServerConfig } from './rooms';
import type { DataStore } from './store';
import { CHARACTERS } from '../engine/characters';
import { ACHIEVEMENTS } from '../engine/types';
import { unlocksForLevel } from '../engine/profile';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

// The active release directory is /opt/trust-nobody/releases/<commit-sha> and
// the systemd WorkingDirectory is /opt/trust-nobody/current (a symlink), so the
// resolved process working directory identifies the running release. An
// explicit TRUST_NOBODY_RELEASE_SHA environment value takes priority (used by
// tests). Returns null outside a release layout.
function resolveReleaseSha(): string | null {
  const fromEnv = (process.env.TRUST_NOBODY_RELEASE_SHA || '').trim().toLowerCase();
  if (/^[0-9a-f]{40}$/.test(fromEnv)) return fromEnv;
  try {
    const base = path.basename(fs.realpathSync(process.cwd())).toLowerCase();
    if (/^[0-9a-f]{40}$/.test(base)) return base;
  } catch { /* keep null */ }
  return null;
}

async function probeReadiness(store: DataStore): Promise<{ ready: boolean; error?: string }> {
  if (!store.ping) return { ready: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(store.ping()),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 2500);
      }),
    ]);
    return { ready: true };
  } catch {
    return { ready: false, error: 'database_unavailable' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface TrustNobodyServer {
  config: ServerConfig;
  fastify: ReturnType<typeof Fastify>;
  io: IOServer;
  store: DataStore;
  rooms: RoomManager;
  listen(): Promise<{ port: number; url: string }>;
  close(): Promise<void>;
}

export async function buildServer(overrides: Partial<ServerConfig> = {}): Promise<TrustNobodyServer> {
  const config: ServerConfig = { ...loadConfig(), ...overrides };
  // DATABASE_URL (Supabase PostgreSQL) wins; otherwise use the local SQLite file.
  // Dynamic imports keep the native SQLite module out of PostgreSQL deployments.
  let store: DataStore;
  if (config.databaseUrl) {
    const { PgStore } = await import('./pgStore');
    store = new PgStore(config.databaseUrl, config.databaseSsl, config.databaseSslCa);
  } else {
    const { Store } = await import('./db');
    store = new Store(config.databasePath);
  }
  const fastify = Fastify({ logger: false, bodyLimit: 32 * 1024 });
  const releaseSha = resolveReleaseSha();

  const io = new IOServer(fastify.server, {
    cors: {
      origin: config.allowedOrigins === '*' ? true : config.allowedOrigins.split(',').map((s) => s.trim()),
      methods: ['GET', 'POST'],
    },
    pingInterval: 20000,
    pingTimeout: 15000,
    maxHttpBufferSize: 100_000,
  });
  const rooms = new RoomManager(io, store, config);
  rooms.attach();

  let keepAlive: ReturnType<typeof setInterval> | null = null;

  fastify.addHook('onRequest', async (req, reply) => {
    // CORS. The website can live on another origin (Cloudflare Pages) while
    // this server holds the API and Socket.IO.
    const origin = (req.headers.origin || '').replace(/\/$/, '');
    let allowOrigin: string | null = null;
    if (config.allowedOrigins === '*') allowOrigin = '*';
    else {
      const allowed = config.allowedOrigins.split(',').map((s) => s.trim().replace(/\/$/, ''));
      if (origin && allowed.includes(origin)) allowOrigin = origin;
    }
    if (allowOrigin) {
      reply.header('access-control-allow-origin', allowOrigin);
      if (allowOrigin !== '*') reply.header('vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      // Browser preflight for JSON POSTs (/api/register, /api/login) with x-guest-token.
      if (allowOrigin) {
        reply.header('access-control-allow-methods', 'GET,POST,OPTIONS');
        reply.header('access-control-allow-headers', req.headers['access-control-request-headers'] || 'content-type,x-guest-token,authorization');
        reply.header('access-control-max-age', '86400');
      }
      return reply.code(204).send();
    }
    if (req.url.startsWith('/api')) {
      reply.header('x-content-type-options', 'nosniff');
      reply.header('referrer-policy', 'same-origin');
    }
  });

  const tokenOf = (req: { headers: Record<string, unknown> }): string => {
    const h = (req.headers['x-guest-token'] || req.headers['authorization'] || '') as string;
    if (!h) return '';
    return h.startsWith('Bearer ') ? h.slice(7) : h;
  };

  // Readiness: HTTP 200 only when the data store answers (PostgreSQL SELECT 1
  // or SQLite without a remote dependency). Includes the running release SHA so
  // deployment scripts and the release workflow can verify the intended commit
  // is actually serving, not an old process.
  fastify.get('/api/health', async (_req, reply) => {
    const db = await probeReadiness(store);
    reply.header('cache-control', 'no-store');
    if (!db.ready) reply.code(503);
    return {
      ok: db.ready,
      ready: db.ready,
      ...(db.error ? { error: db.error } : {}),
      database: db.ready ? 'ok' : 'unavailable',
      release: releaseSha,
      draining: rooms.isDraining(),
      now: Date.now(),
      uptimeSec: Math.round(process.uptime()),
    };
  });

  // Internal deployment control. These endpoints are only for the deployment
  // scripts on the same host. They require DEPLOY_TOKEN, reject requests that
  // carry proxy headers (so public traffic through Caddy is always refused),
  // and only answer on loopback sockets. Caddy also blocks /api/internal/*.
  const internalAuthorized = (req: { headers: Record<string, unknown>; socket: { remoteAddress?: string } }): boolean => {
    if (!config.deployToken) return false;
    const h = req.headers;
    if (h['x-forwarded-for'] || h['x-forwarded-host'] || h['forwarded'] || h['x-real-ip']) return false;
    const remote = req.socket.remoteAddress || '';
    const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!isLoopback) return false;
    const supplied = typeof h['x-deploy-token'] === 'string' ? h['x-deploy-token'] : '';
    const a = Buffer.from(supplied);
    const b = Buffer.from(config.deployToken);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const internalDenied = (reply: any) => {
    if (!config.deployToken) { reply.code(404); return { ok: false, error: 'not_found' }; }
    reply.code(403);
    return { ok: false, error: 'forbidden' };
  };

  fastify.post('/api/internal/drain', async (req, reply) => {
    if (!internalAuthorized(req)) return internalDenied(reply);
    reply.header('cache-control', 'no-store');
    return { ok: true, ...rooms.beginDrain() };
  });

  fastify.post('/api/internal/drain/cancel', async (req, reply) => {
    if (!internalAuthorized(req)) return internalDenied(reply);
    reply.header('cache-control', 'no-store');
    return { ok: true, ...rooms.cancelDrain() };
  });

  fastify.get('/api/internal/status', async (req, reply) => {
    if (!internalAuthorized(req)) return internalDenied(reply);
    reply.header('cache-control', 'no-store');
    return { ok: true, ...rooms.drainStatus() };
  });

  fastify.get('/api/stats', async () => ({ ...(await rooms.onlineStats()), now: Date.now() }));

  fastify.get('/api/characters', async () => ({ characters: CHARACTERS }));

  fastify.get('/api/config', async () => ({
    quickFillWaitMs: config.quickFillWaitMs,
    disconnectGraceMs: config.disconnectGraceMs,
    publicUrl: config.publicUrl,
    achievements: ACHIEVEMENTS,
  }));

  fastify.get('/api/leaderboard', async (req) => {
    const q = (req.query || {}) as { period?: string; category?: string };
    const period = q.period === 'daily' || q.period === 'weekly' ? q.period : 'all';
    const allowed = ['earnings', 'single', 'betrayals', 'cooperative', 'finalist_rate'];
    const category = q.category && allowed.includes(q.category) ? q.category : 'earnings';
    return await store.leaderboard(period, category);
  });

  fastify.get('/api/me', async (req, reply) => {
    const guest = await store.guestByToken(tokenOf(req));
    if (!guest) { reply.code(401); return { ok: false, error: 'not_authenticated' }; }
    const profile = (await store.getProfile(guest.id))!;
    return { ok: true, token: guest.token, profile, unlocks: unlocksForLevel(profile.level), characters: CHARACTERS };
  });

  fastify.post('/api/register', async (req, reply) => {
    const guest = await store.guestByToken(tokenOf(req));
    if (!guest) { reply.code(401); return { ok: false, error: 'not_authenticated' }; }
    const body = (req.body || {}) as { username?: unknown; password?: unknown };
    const username = sanitizeText(body.username, 32).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!/^[a-z0-9_]{3,16}$/.test(username)) return { ok: false, error: 'bad_username' };
    if (password.length < 6 || password.length > 100) return { ok: false, error: 'bad_password' };
    const res = await store.registerAccount(guest.id, username, password);
    if (!res.ok) return res;
    return { ok: true, profile: await store.getProfile(guest.id), token: guest.token };
  });

  fastify.post('/api/login', async (req, reply) => {
    const body = (req.body || {}) as { username?: unknown; password?: unknown };
    const username = sanitizeText(body.username, 32).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    const key = (req.ip || 'unknown') + ':' + username;
    if (!rooms.rateLimitLogin(key)) { reply.code(429); return { ok: false, error: 'slow_down' }; }
    const guest = await store.loginAccount(username, password);
    if (!guest) { reply.code(401); return { ok: false, error: 'invalid_credentials' }; }
    await store.touchGuest(guest.id);
    const profile = (await store.getProfile(guest.id))!;
    return { ok: true, token: guest.token, profile };
  });

  // static client build (single-server mode: `npm start`)
  // Vite writes `dist/index.template.html` (see vite.config.ts). The server fills
  // `__SITE_URL__` with the public origin for canonical, Open Graph and JSON-LD.
  // When the page is built for a static host (Cloudflare Pages, PUBLIC_URL or
  // CF_PAGES_URL set), Vite fills the tags and writes robots.txt, sitemap.xml
  // and _redirects itself. This server then only handles the API and Socket.IO.
  const distDir = path.join(rootDir, 'dist');
  const templatePath = path.join(distDir, 'index.template.html');
  const legacyIndexPath = path.join(distDir, 'index.html');
  const pagePath = fs.existsSync(templatePath) ? templatePath : legacyIndexPath;
  if (fs.existsSync(distDir) && fs.existsSync(pagePath)) {
    const siteUrl = config.publicUrl.replace(/\/+$/, '');
    const pageTemplate = fs.readFileSync(pagePath, 'utf8');
    const renderPage = () => pageTemplate.replaceAll('__SITE_URL__', siteUrl);
    fastify.register(fastifyStatic, { root: distDir, prefix: '/', wildcard: false, index: false });
    fastify.get('/', (_req, reply) => reply.type('text/html; charset=utf-8').send(renderPage()));
    if (pagePath === templatePath) {
      fastify.get('/index.html', (_req, reply) => reply.redirect('/', 301));
    }
    // Single-server mode builds these two routes here. A prebuilt static bundle
    // (Cloudflare Pages build copied into dist/) already ships robots.txt and
    // sitemap.xml as files, so the static handler serves them instead.
    if (!fs.existsSync(path.join(distDir, 'robots.txt'))) {
      fastify.get('/robots.txt', (_req, reply) => reply
        .type('text/plain; charset=utf-8')
        .send(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${siteUrl}/sitemap.xml\n`));
    }
    if (!fs.existsSync(path.join(distDir, 'sitemap.xml'))) {
      fastify.get('/sitemap.xml', (_req, reply) => reply
        .type('application/xml; charset=utf-8')
        .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${siteUrl}/</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`));
    }
    fastify.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api') && !req.url.startsWith('/socket.io') && !req.url.startsWith('/ws')) {
        return reply.type('text/html; charset=utf-8').send(renderPage());
      }
      reply.code(404).send({ ok: false, error: 'not_found' });
    });
  } else {
    fastify.setNotFoundHandler((_req, reply) => reply.code(404).send({ ok: false, error: 'not_found' }));
  }

  return {
    config, fastify, io, store, rooms,
    async listen() {
      if (store.init) await store.init();
      await fastify.listen({ port: config.port, host: config.host });
      rooms.startTicker();
      if (config.databaseUrl) {
        // Supabase free projects pause after a week without activity. One small
        // query every 6 hours keeps the project active and the pool warm.
        keepAlive = setInterval(() => {
          void Promise.resolve(store.ping?.()).catch((err) => console.error('[db] keep-alive failed:', (err as Error).message));
        }, 6 * 3600 * 1000);
        keepAlive.unref?.();
      }
      const addr = fastify.server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      return { port, url: `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${port}` };
    },
    async close() {
      rooms.stop();
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
      try {
        io.emit('toast', { text: 'Server is restarting. Reconnect in a moment.', kind: 'info' });
      } catch { /* clients may already be gone */ }
      // io.close stops new Socket.IO connections and closes the HTTP server;
      // fastify.close and the PostgreSQL pool close cleanly after it.
      await new Promise<void>((resolve) => io.close(() => resolve()));
      try { await fastify.close(); } catch (_) { /* ignore */ }
      await store.close();
    },
  };
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  start().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

async function start() {
  const server = await buildServer();
  const { url } = await server.listen();
  console.log(`TRUST NOBODY server listening on ${url}`);
  console.log(`Health: ${url}/api/health`);
  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received, shutting down gracefully...`);
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
}
