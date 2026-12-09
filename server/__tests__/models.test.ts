import { describe, it, expect, beforeEach } from 'vitest';
import type { ModelDetail } from '@shared/api';
import { makeApp, MODEL_YAML, type TestApp } from './helpers.ts';
import { canonicalModelYaml } from '../yaml.ts';
import { parseYaml } from '../../src/utils/yaml/yamlParser';

const ALICE = 'alice@example.com';
const BOB = 'bob@example.com';

describe('models API', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await makeApp();
  });

  const create = async (user = ALICE, content = MODEL_YAML) => {
    const res = await t.as(user, { method: 'POST', url: '/api/models', payload: { content } });
    expect(res.statusCode).toBe(201);
    return res.json<ModelDetail>();
  };

  it('serves /healthz without auth and rejects unauthenticated API calls', async () => {
    expect((await t.app.inject({ url: '/healthz' })).statusCode).toBe(200);
    expect((await t.app.inject({ url: '/api/models' })).statusCode).toBe(403);
  });

  it('rejects state-changing requests without the CSRF header', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/models',
      headers: { 'x-test-user': ALICE },
      payload: { content: MODEL_YAML },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('csrf');
  });

  it('creates a model, deriving the name from the YAML and storing the canonical text the editor writes', async () => {
    const model = await create(ALICE, `# a comment\n${MODEL_YAML.replace('\n\nassets:', '\n   \nassets:')}`);
    expect(model).toMatchObject({ name: 'Test Model', version: 1, content: canonicalModelYaml(parseYaml(MODEL_YAML)), github: null });
    expect(model.content).not.toContain('#');
    expect(model.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('rejects content that is not a valid threat model', async () => {
    const res = await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: 'just: [a, list' } });
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('invalid_model');
  });

  it('lists only the caller’s models, newest first', async () => {
    const a = await create();
    await create(BOB);
    const res = await t.as(ALICE, { url: '/api/models' });
    expect(res.json().models.map((m: ModelDetail) => m.id)).toEqual([a.id]);
    expect(res.json().models[0]).not.toHaveProperty('content');
  });

  it('isolates users: another user gets 404 for every operation', async () => {
    const a = await create();
    expect((await t.as(BOB, { url: `/api/models/${a.id}` })).statusCode).toBe(404);
    expect(
      (await t.as(BOB, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: MODEL_YAML, baseVersion: 1 } })).statusCode,
    ).toBe(404);
    expect((await t.as(BOB, { method: 'DELETE', url: `/api/models/${a.id}` })).statusCode).toBe(404);
    expect((await t.as(ALICE, { url: `/api/models/${a.id}` })).statusCode).toBe(200);
  });

  it('updates with optimistic versioning and returns the current model on conflict', async () => {
    const a = await create();
    const v2 = MODEL_YAML.replace('name: Test Model', 'name: Renamed');
    const ok = await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: v2, baseVersion: 1 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ version: 2, name: 'Renamed' });

    const stale = await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: MODEL_YAML, baseVersion: 1 } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().current).toMatchObject({ version: 2, content: v2 });
  });

  it('accepts schema-invalid but well-formed YAML on autosave, and rejects malformed YAML', async () => {
    const a = await create();
    const wip = await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: 'name: WIP\ncomponents: oops', baseVersion: 1 } });
    expect(wip.statusCode).toBe(200);
    const broken = await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: 'a: [b', baseVersion: 2 } });
    expect(broken.statusCode).toBe(422);
  });

  it('renames by rewriting the YAML name field', async () => {
    const a = await create();
    const res = await t.as(ALICE, { method: 'PATCH', url: `/api/models/${a.id}`, payload: { name: 'New Name' } });
    expect(res.statusCode).toBe(200);
    const got = (await t.as(ALICE, { url: `/api/models/${a.id}` })).json<ModelDetail>();
    expect(got.name).toBe('New Name');
    expect(got.content).toContain('name: New Name');
    expect(got.content).toContain('description: A model for tests');
  });

  it('renames an in-progress edit that fails the schema by replacing the name line', async () => {
    const a = await create();
    await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: 'name: WIP\ncomponents: oops\n', baseVersion: 1 } });
    const res = await t.as(ALICE, { method: 'PATCH', url: `/api/models/${a.id}`, payload: { name: 'Has: colon' } });
    expect(res.statusCode).toBe(200);
    const got = (await t.as(ALICE, { url: `/api/models/${a.id}` })).json<ModelDetail>();
    expect(got.content).toBe("name: 'Has: colon'\ncomponents: oops\n");
  });

  it('duplicates with a new name and id', async () => {
    const a = await create();
    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${a.id}/duplicate`, payload: {} });
    expect(res.statusCode).toBe(201);
    const copy = res.json<ModelDetail>();
    expect(copy.id).not.toBe(a.id);
    expect(copy.name).toBe('Test Model (copy)');
    expect(copy.content).toContain('name: Test Model (copy)');
  });

  it('deletes', async () => {
    const a = await create();
    expect((await t.as(ALICE, { method: 'DELETE', url: `/api/models/${a.id}` })).statusCode).toBe(204);
    expect((await t.as(ALICE, { url: `/api/models/${a.id}` })).statusCode).toBe(404);
  });

  it('shares a snapshot that another user copies into their own models', async () => {
    const a = await create();
    const share = await t.as(ALICE, { method: 'POST', url: `/api/models/${a.id}/shares` });
    expect(share.statusCode).toBe(201);
    const { token } = share.json();

    // Later edits don't change the snapshot.
    await t.as(ALICE, { method: 'PUT', url: `/api/models/${a.id}`, payload: { content: MODEL_YAML.replace('Test Model', 'Later'), baseVersion: 1 } });

    const copy = await t.as(BOB, { method: 'POST', url: `/api/shares/${token}/copy` });
    expect(copy.statusCode).toBe(201);
    const bobs = copy.json<ModelDetail>();
    expect(bobs.name).toBe('Test Model');
    expect((await t.as(BOB, { url: '/api/models' })).json().models).toHaveLength(1);
    expect((await t.as(BOB, { method: 'POST', url: '/api/shares/nope/copy' })).statusCode).toBe(400);
  });

  it('rate-limits per user, not globally', async () => {
    const limited = await makeApp(undefined, 3);
    for (let i = 0; i < 3; i++) expect((await limited.as(ALICE, { url: '/api/models' })).statusCode).toBe(200);
    const blocked = await limited.as(ALICE, { url: '/api/models' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('rate_limited');
    expect((await limited.as(BOB, { url: '/api/models' })).statusCode).toBe(200);
    expect((await limited.app.inject({ url: '/healthz' })).statusCode).toBe(200);
  });

  it('rejects malformed ids', async () => {
    expect((await t.as(ALICE, { url: '/api/models/..%2Fetc' })).statusCode).toBe(400);
  });
});
