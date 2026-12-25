// Split hosting: the website is on Cloudflare Pages and the game server runs
// on another origin (Oracle Cloud). The browser sends CORS preflights for the
// JSON POST requests and needs CORS headers on the API GETs and Socket.IO.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer } from './helpers';
import type { TrustNobodyServer } from '../../src/server/index';

const PAGES = 'https://trust-nobody.pages.dev';
let server: TrustNobodyServer;
let url: string;

beforeAll(async () => {
  ({ server, url } = await startTestServer({ allowedOrigins: PAGES }));
});

afterAll(async () => {
  await server.close();
});

describe('Split hosting CORS (Cloudflare Pages website, separate game server)', () => {
  it('answers the preflight for JSON POSTs from the website origin', async () => {
    const res = await fetch(url + '/api/login', {
      method: 'OPTIONS',
      headers: {
        origin: PAGES,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'content-type,x-guest-token',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(PAGES);
    expect(res.headers.get('access-control-allow-methods')).toContain('POST');
    expect(res.headers.get('access-control-allow-headers')).toContain('x-guest-token');
  });

  it('allows API GETs from the website origin and sends no CORS grant to other origins', async () => {
    const ok = await fetch(url + '/api/stats', { headers: { origin: PAGES } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(PAGES);

    const other = await fetch(url + '/api/stats', { headers: { origin: 'https://evil.example' } });
    expect(other.status).toBe(200);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();

    const pre = await fetch(url + '/api/login', {
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
    });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
  });
});
