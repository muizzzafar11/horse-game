// TLS option building for the PostgreSQL adapter. These tests do not connect
// to a database; they check the fail-closed verify mode and CA handling.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prepareConnection } from '../../src/server/pgStore';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-pgssl-'));
const caFile = path.join(tmpDir, 'ca.crt');
fs.writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('PostgreSQL TLS options (prepareConnection)', () => {
  it('keeps localhost connections on auto mode without TLS', () => {
    const opts = prepareConnection('postgresql://postgres@127.0.0.1:5432/postgres', 'auto');
    expect(opts.ssl).toBe(false);
  });

  it('does not verify the certificate in legacy auto mode for remote hosts', () => {
    const opts = prepareConnection('postgresql://u:p@db.example.com:5432/postgres', 'auto');
    expect(opts.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('verifies the certificate and hostname in verify mode', () => {
    const opts = prepareConnection('postgresql://u:p@aws-0-eu-central-1.pooler.supabase.com:5432/postgres', 'verify');
    expect(opts.ssl).toEqual({ rejectUnauthorized: true });
  });

  it('adds the Supabase CA certificate in verify mode', () => {
    const url = 'postgresql://postgres.ref:pw@aws-0-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require&sslrootcert=/tmp/ignored';
    const opts = prepareConnection(url, 'verify', caFile);
    expect(opts.connectionString).not.toContain('sslmode');
    expect(opts.connectionString).not.toContain('sslrootcert');
    expect(opts.connectionString).toContain('pooler.supabase.com');
    expect(opts.ssl).toMatchObject({ rejectUnauthorized: true });
    expect((opts.ssl as { ca?: string }).ca).toContain('BEGIN CERTIFICATE');
  });

  it('accepts verify-full and verify-ca as aliases of verify', () => {
    for (const mode of ['verify-full', 'verify-ca']) {
      const opts = prepareConnection('postgresql://u:p@db.example.com:5432/postgres', mode);
      expect(opts.ssl).toEqual({ rejectUnauthorized: true });
    }
  });

  it('keeps require encrypted but unverified and disable without TLS', () => {
    expect(prepareConnection('postgresql://u:p@db.example.com:5432/postgres', 'require').ssl)
      .toEqual({ rejectUnauthorized: false });
    expect(prepareConnection('postgresql://u:p@db.example.com:5432/postgres', 'disable').ssl).toBe(false);
  });

  it('fails on an unknown SSL mode and on a missing CA file', () => {
    expect(() => prepareConnection('postgresql://u:p@db.example.com:5432/postgres', 'bogus')).toThrow(/Invalid DATABASE_SSL/);
    expect(() => prepareConnection('postgresql://u:p@db.example.com:5432/postgres', 'verify', path.join(tmpDir, 'missing.crt')))
      .toThrow(/Cannot read DATABASE_SSL_CA/);
  });
});
