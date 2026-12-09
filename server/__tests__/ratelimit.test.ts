import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { UnsecuredJWT } from 'jose';
import { buildApp } from '../app.ts';
import { openDb } from '../db.ts';

describe('rate limiting with the production key', () => {
  it('buckets by the Access email claim, before authentication', async () => {
    const app = await buildApp({
      cfg: { webRoot: null, logLevel: 'silent' },
      db: openDb(':memory:'),
      secretKey: randomBytes(32),
      logger: false,
      rateLimitPerMinute: 2,
      // Accept anything with a token; the limiter must still separate users.
      authenticate: async (h) => (h['cf-access-jwt-assertion'] ? { ok: true, email: 'x@y.z' } : { ok: false, reason: 'none' }),
    });
    const tokenFor = (email: string) => new UnsecuredJWT({ email }).encode();
    const get = (email?: string) =>
      app.inject({ url: '/api/models', headers: email ? { 'cf-access-jwt-assertion': tokenFor(email) } : {} });

    expect((await get('alice@example.com')).statusCode).toBe(200);
    expect((await get('Alice@Example.com')).statusCode).toBe(200);
    expect((await get('alice@example.com')).statusCode).toBe(429);
    expect((await get('bob@example.com')).statusCode).toBe(200);

    // No token: keyed by IP, and throttled before the (failing) auth check runs.
    expect((await get()).statusCode).toBe(403);
    expect((await get()).statusCode).toBe(403);
    expect((await get()).statusCode).toBe(429);
  });
});
