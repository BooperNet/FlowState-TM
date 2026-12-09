import { describe, it, expect } from 'vitest';
import type { ModelDetail, SyncResult } from '@shared/api';
import { makeApp, MODEL_YAML, stubFetch } from './helpers.ts';
import { assertPath, assertRef } from '../github.ts';

const ALICE = 'alice@example.com';
const TOKEN = 'ghp_secret_token_value_1234567890';

const user = () => ({ body: { login: 'alice-gh', id: 1, avatar_url: '', name: null }, headers: { 'X-OAuth-Scopes': 'repo' } });

async function connected(routes: Parameters<typeof stubFetch>[0] = []) {
  const stub = stubFetch([['GET /user', user], ...routes]);
  const t = await makeApp(stub.fn);
  const res = await t.as(ALICE, { method: 'PUT', url: '/api/github/credentials/github.com', payload: { token: TOKEN, action: 'commit' } });
  expect(res.statusCode).toBe(200);
  return { ...t, stub };
}

describe('GitHub credentials', () => {
  it('validates, stores encrypted, and never returns the token', async () => {
    const t = await connected();
    const list = await t.as(ALICE, { url: '/api/github/credentials' });
    expect(list.json().credentials).toEqual([expect.objectContaining({ domain: 'github.com', login: 'alice-gh' })]);
    expect(list.body).not.toContain(TOKEN);

    const raw = t.db.prepare('SELECT token_enc FROM github_credentials').get() as { token_enc: Uint8Array };
    expect(Buffer.from(raw.token_enc).toString('latin1')).not.toContain(TOKEN);

    // Other users have no credential.
    expect((await t.as('bob@example.com', { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it('rejects a classic token missing the scope the action needs', async () => {
    const stub = stubFetch([['GET /user', () => ({ ...user(), headers: { 'X-OAuth-Scopes': 'public_repo' } })]]);
    const t = await makeApp(stub.fn);
    const res = await t.as(ALICE, { method: 'PUT', url: '/api/github/credentials/github.com', payload: { token: TOKEN, action: 'commit' } });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: 'github_token_rejected', tokenType: 'classic', missingPermissions: ['Missing scope: repo'] });
    expect((await t.as(ALICE, { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it('rejects unknown domains', async () => {
    const t = await makeApp(stubFetch([]).fn);
    const res = await t.as(ALICE, { method: 'PUT', url: '/api/github/credentials/evil.example', payload: { token: TOKEN } });
    expect(res.statusCode).toBe(400);
  });

  it('answers 401 github_not_connected when no token is stored', async () => {
    const t = await makeApp(stubFetch([]).fn);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('github_not_connected');
  });

  it('deletes', async () => {
    const t = await connected();
    expect((await t.as(ALICE, { method: 'DELETE', url: '/api/github/credentials/github.com' })).statusCode).toBe(204);
    expect((await t.as(ALICE, { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });
});

describe('GitHub browsing', () => {
  it('sends the stored token and lists threat models with one tree request', async () => {
    const t = await connected([
      [
        'GET /repos/acme/app/git/trees/main',
        ({ headers }) => {
          expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
          return {
            body: {
              truncated: false,
              tree: [
                { path: '.threat-models/a.yaml', type: 'blob', sha: 's1', size: 10 },
                { path: '.threat-models/sub/b.yml', type: 'blob', sha: 's2', size: 20 },
                { path: '.threat-models/readme.md', type: 'blob', sha: 's3' },
                { path: 'src/x.yaml', type: 'blob', sha: 's4' },
                { path: '.threat-models/sub', type: 'tree', sha: 's5' },
              ],
            },
          };
        },
      ],
    ]);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/threat-models?ref=main' });
    expect(res.statusCode).toBe(200);
    expect(res.json().files.map((f: { path: string }) => f.path)).toEqual(['.threat-models/a.yaml', '.threat-models/sub/b.yml']);
  });

  it('decodes file content as UTF-8', async () => {
    const t = await connected([
      ['GET /repos/acme/app/contents/.threat-models/a.yaml', () => ({ body: { type: 'file', sha: 'abc', content: Buffer.from('name: Café ☕').toString('base64') } })],
    ]);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/file?path=.threat-models/a.yaml&ref=main' });
    expect(res.json()).toEqual({ content: 'name: Café ☕', sha: 'abc' });
  });

  it('refuses paths and names that could escape the repository', async () => {
    const t = await connected();
    expect((await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/file?path=../../user' })).statusCode).toBe(400);
    expect((await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/file?path=/etc' })).statusCode).toBe(400);
    expect((await t.as(ALICE, { url: '/api/github/github.com/repos/acme/..%2F..%2Fuser/branches' })).statusCode).toBe(400);
    expect(() => assertPath('a/./b')).toThrow();
    expect(() => assertRef('main..evil')).toThrow();
    expect(() => assertRef('feature/x')).not.toThrow();
    // Only /user was called (credential setup); nothing reached GitHub.
    expect(t.stub.calls.map((c) => c.url)).toEqual(['/user']);
  });

  it('maps GitHub 401 to github_unauthorized', async () => {
    const t = await connected([['GET /repos/acme/app/branches', () => ({ status: 401, body: { message: 'Bad credentials' } })]]);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/branches' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'github_unauthorized', message: 'Bad credentials' });
  });
});

describe('GitHub commit and sync', () => {
  const commitBody = (model: ModelDetail, extra: object = {}) => ({
    domain: 'github.com',
    owner: 'acme',
    repo: 'app',
    branch: 'main',
    path: '.threat-models/app.yaml',
    message: 'Update threat model',
    sha: 'old-sha',
    content: model.content,
    baseVersion: model.version,
    ...extra,
  });

  it('commits one file via the Contents API and links the model', async () => {
    let committed = '';
    const t = await connected([
      [
        'PUT /repos/acme/app/contents/.threat-models/app.yaml',
        ({ body }) => {
          const b = body as { sha: string; branch: string; content: string };
          expect(b).toMatchObject({ sha: 'old-sha', branch: 'main' });
          committed = Buffer.from(b.content, 'base64').toString('utf8');
          return { body: { content: { sha: 'new-sha' }, commit: { sha: 'commit-1' } } };
        },
      ],
    ]);
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json<ModelDetail>();
    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model) });
    expect(res.statusCode).toBe(200);
    expect(committed).toBe(model.content);
    expect(res.json()).toMatchObject({ commitSha: 'commit-1', fileCount: 1, model: { version: 2, github: { sha: 'new-sha', path: '.threat-models/app.yaml' } } });

    const stored = (await t.as(ALICE, { url: `/api/models/${model.id}` })).json<ModelDetail>();
    expect(stored.github).toMatchObject({ owner: 'acme', repository: 'app', sha: 'new-sha' });
  });

  it('commits attachments atomically and refuses when the remote file moved', async () => {
    let remoteSha = 'old-sha';
    const t = await connected([
      ['GET /repos/acme/app/contents/.threat-models/app.yaml', () => ({ body: { type: 'file', sha: remoteSha, content: '' } })],
      ['GET /repos/acme/app/git/ref/heads/main', () => ({ body: { object: { sha: 'base' } } })],
      ['GET /repos/acme/app/git/commits/base', () => ({ body: { tree: { sha: 'tree0' } } })],
      ['POST /repos/acme/app/git/blobs', () => ({ body: { sha: 'blob-png' } })],
      [
        'POST /repos/acme/app/git/trees',
        ({ body }) => {
          const tree = (body as { tree: Array<{ path: string; sha?: string }> }).tree;
          expect(tree.map((e) => e.path)).toEqual(['.threat-models/app.yaml', '.threat-models/app.png']);
          expect(tree[1].sha).toBe('blob-png');
          return { body: { sha: 'tree1' } };
        },
      ],
      ['POST /repos/acme/app/git/commits', () => ({ body: { sha: 'commit-2' } })],
      ['PATCH /repos/acme/app/git/refs/heads/main', ({ body }) => {
        expect(body).toEqual({ sha: 'commit-2', force: false });
        remoteSha = 'yaml-sha-2';
        return { body: {} };
      }],
    ]);
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json<ModelDetail>();
    const attachments = [{ path: '.threat-models/app.png', content: 'iVBORw0KGgo=', isBase64: true }];

    const conflict = await t.as(ALICE, {
      method: 'POST',
      url: `/api/models/${model.id}/github/commit`,
      payload: commitBody(model, { sha: 'stale', attachments }),
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe('github_conflict');

    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, { attachments }) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ commitSha: 'commit-2', fileCount: 2, model: { github: { sha: 'yaml-sha-2' } } });
  });

  it('returns 409 conflict when the model changed since the client loaded it', async () => {
    const t = await connected();
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json<ModelDetail>();
    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, { baseVersion: 7 }) });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('conflict');
    expect(t.stub.calls).toHaveLength(1); // only the credential check
  });

  it('syncs control statuses from issues in the linked repository', async () => {
    const t = await connected([
      ['GET /repos/acme/app/contents/.threat-models/app.yaml', () => ({ body: { type: 'file', sha: 'remote-newer', content: '' } })],
      ['GET /repos/acme/app/commits', () => ({ body: [{ commit: { author: { date: '2026-12-01T10:00:00Z' } } }] })],
      ['GET /repos/acme/app/issues/1', () => ({ body: { state: 'closed', state_reason: 'completed', labels: [] } })],
      ['GET /repos/acme/app/issues/2', () => ({ status: 404, body: { message: 'Not Found' } })],
    ]);
    const github = { domain: 'github.com', owner: 'acme', repository: 'app', branch: 'main', path: '.threat-models/app.yaml', sha: 'local', loadedAt: 1 };
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML, github } })).json<ModelDetail>();

    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/sync` });
    expect(res.statusCode).toBe(200);
    const sync = res.json<SyncResult>();
    expect(sync.fileConflict).toBe(true);
    expect(sync.fileUpdatedAt).toBe('2026-12-01T10:00:00Z');
    expect(sync.controlsSynced).toEqual([
      expect.objectContaining({ ref: 'c1', synced: true, oldStatus: 'To Do', newStatus: 'Done' }),
      expect.objectContaining({ ref: 'c2', synced: false, issueMissing: true }),
    ]); // c3 links another repository and is skipped
  });

  it('refuses to sync an unlinked model', async () => {
    const t = await connected();
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json<ModelDetail>();
    expect((await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/sync` })).statusCode).toBe(400);
  });
});
