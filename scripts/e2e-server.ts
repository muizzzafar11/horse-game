// Dedicated server for Playwright E2E tests: fast round timers, short grace
// windows, quick matchmaking fill and a separate database file.
export {};
process.env.FAST_MATCHES = process.env.FAST_MATCHES || 'true';
// Ignore an ambient PORT from the shell: E2E always uses its own port.
delete process.env.PORT;
process.env.GAME_PORT = process.env.E2E_PORT || '8790';
process.env.GAME_HOST = process.env.GAME_HOST || '127.0.0.1';
process.env.NODE_ENV = 'production';
process.env.DATABASE_PATH = process.env.E2E_DB || './data/e2e.db';
// E2E uses the local SQLite file unless E2E_DATABASE_URL is given explicitly.
process.env.DATABASE_URL = process.env.E2E_DATABASE_URL || '';
process.env.QUICK_FILL_WAIT_MS = process.env.QUICK_FILL_WAIT_MS || '700';
process.env.DISCONNECT_GRACE_MS = process.env.DISCONNECT_GRACE_MS || '1500';
process.env.LOBBY_GRACE_MS = process.env.LOBBY_GRACE_MS || '700';
process.env.PUBLIC_URL = process.env.PUBLIC_URL || `http://127.0.0.1:${process.env.GAME_PORT}`;
process.env.ANALYTICS_ENABLED = process.env.ANALYTICS_ENABLED || 'true';

const { buildServer } = await import('../src/server/index');
const server = await buildServer();
const { url } = await server.listen();
console.log(`E2E server listening on ${url}`);
const shutdown = async () => { await server.close(); process.exit(0); };
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
