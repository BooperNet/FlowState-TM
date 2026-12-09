import { describe, it, expect, beforeAll } from 'vitest';
import { SignJWT, generateKeyPair, exportJWK, createLocalJWKSet, type JWTVerifyGetKey, type CryptoKey } from 'jose';
import { makeAuthenticator } from '../auth.ts';
import { loadConfig } from '../config.ts';
import { seal, open } from '../crypto.ts';
import { randomBytes } from 'node:crypto';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-tag';

describe('Access authenticator', () => {
  let privateKey: CryptoKey;
  let jwks: JWTVerifyGetKey;
  const auth = makeAuthenticatorFactory();

  function makeAuthenticatorFactory() {
    return () => makeAuthenticator({ mode: 'access', teamDomain: TEAM, audience: AUD, allowedEmails: new Set(['alice@example.com']) }, jwks);
  }

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
    jwks = createLocalJWKSet({ keys: [jwk] });
  });

  const token = (claims: Record<string, unknown>, opts: { aud?: string; iss?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? `https://${TEAM}`)
      .setAudience(opts.aud ?? AUD)
      .setExpirationTime('5m')
      .sign(privateKey);

  it('accepts a valid token for an allowed email, normalizing case', async () => {
    const result = await auth()({ 'cf-access-jwt-assertion': await token({ email: 'Alice@Example.com' }) });
    expect(result).toEqual({ ok: true, email: 'alice@example.com' });
  });

  it('rejects missing, wrong-audience, wrong-issuer and disallowed tokens', async () => {
    expect((await auth()({})).ok).toBe(false);
    expect((await auth()({ 'cf-access-jwt-assertion': await token({ email: 'alice@example.com' }, { aud: 'other' }) })).ok).toBe(false);
    expect((await auth()({ 'cf-access-jwt-assertion': await token({ email: 'alice@example.com' }, { iss: 'https://evil' }) })).ok).toBe(false);
    expect((await auth()({ 'cf-access-jwt-assertion': await token({ email: 'mallory@example.com' }) })).ok).toBe(false);
  });
});

describe('config', () => {
  it('only allows dev auth on loopback', () => {
    expect(() => loadConfig({ AUTH_MODE: 'dev', HOST: '0.0.0.0' })).toThrow(/only allowed with HOST=127.0.0.1/);
    expect(loadConfig({ AUTH_MODE: 'dev', HOST: '127.0.0.1' }).auth).toEqual({ mode: 'dev', email: 'dev@localhost' });
  });

  it('requires the secret key and Access settings in access mode', () => {
    const base = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD, ALLOWED_EMAILS: 'a@b.c' };
    expect(() => loadConfig(base)).toThrow(/SECRET_KEY/);
    const cfg = loadConfig({ ...base, SECRET_KEY: randomBytes(32).toString('base64') });
    expect(cfg.auth.mode).toBe('access');
    expect(() => loadConfig({ ...base, SECRET_KEY: 'c2hvcnQ=' })).toThrow(/32 bytes/);
  });
});

describe('token sealing', () => {
  it('round-trips and is bound to its associated data', () => {
    const key = randomBytes(32);
    const sealed = seal(key, 'ghp_x', 'alice\ngithub.com');
    expect(open(key, sealed, 'alice\ngithub.com')).toBe('ghp_x');
    expect(() => open(key, sealed, 'bob\ngithub.com')).toThrow();
    expect(() => open(randomBytes(32), sealed, 'alice\ngithub.com')).toThrow();
  });
});
