import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.ts';
import { openDb } from '../db.ts';

describe('static web client', () => {
  let dir: string;
  let app: FastifyInstance;
  const get = (url: string) => app.inject({ url, headers: { 'x-test-user': 'a@b.c' } });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'flowstate-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>FlowState</title>');
    writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
    app = await buildApp({
      cfg: { webRoot: dir, logLevel: 'silent' },
      db: openDb(':memory:'),
      secretKey: randomBytes(32),
      logger: false,
      authenticate: async (h) => (h['x-test-user'] ? { ok: true, email: String(h['x-test-user']) } : { ok: false, reason: 'none' }),
    });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('serves the SPA shell for / and client routes, uncached', async () => {
    for (const url of ['/', '/m/abc', '/s/token', '/github/o/r/f']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('<title>FlowState</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    }
  });

  it('caches hashed assets forever', async () => {
    const res = await get('/assets/app-abc123.js');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('answers unknown API paths with JSON 404, and requires auth for pages too', async () => {
    const res = await get('/api/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
    expect((await app.inject({ url: '/' })).statusCode).toBe(403);
    // Unknown routes go through auth too, so probing doesn't reveal what exists.
    expect((await app.inject({ method: 'POST', url: '/api/nope' })).statusCode).toBe(403);
    expect((await app.inject({ url: '/assets/app-abc123.js' })).statusCode).toBe(403);
  });
});
