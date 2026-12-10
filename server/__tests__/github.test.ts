import { describe, it, expect } from 'vitest';
import type { ModelDetail, SyncResult } from '@shared/api';
import { createHash } from 'node:crypto';
import { makeApp, MODEL_YAML, stubFetch, type TestApp } from './helpers.ts';
import { assertPath, assertRef } from '../github.ts';

const ALICE = 'alice@example.com';
const TOKEN = 'ghu_access_token_value_1234567890';
const REFRESH = 'ghr_refresh_token_value_1234567890';

type Routes = Parameters<typeof stubFetch>[0];

const user = () => ({ body: { login: 'alice-gh', id: 1, avatar_url: '', name: null } });
const tokenGrant = (over: object = {}) => () => ({
  body: { access_token: TOKEN, expires_in: 28800, refresh_token: REFRESH, refresh_token_expires_in: 15897600, token_type: 'bearer', ...over },
});

/** Run /connect and /callback as `who`; returns the redirect to the landing page. */
async function authorize(t: TestApp, who = ALICE, stateFor = who) {
  const start = await t.as(stateFor, { url: '/api/github/connect/github.com' });
  expect(start.statusCode).toBe(302);
  const url = new URL(String(start.headers.location));
  const state = url.searchParams.get('state')!;
  const done = await t.as(who, { url: `/api/github/callback?code=the-code&state=${encodeURIComponent(state)}` });
  return { authorizeUrl: url, location: String(done.headers.location), state };
}

async function connected(routes: Routes = [], grant: Routes[number][1] = tokenGrant()) {
  const stub = stubFetch([['POST /login/oauth/access_token', grant], ['GET /user', user], ...routes]);
  const t = await makeApp(stub.fn);
  const { location } = await authorize(t);
  expect(location).toBe('/github-connected.html?status=connected');
  return { ...t, stub };
}

describe('GitHub App connection', () => {
  it('sends the user to GitHub with a bound state and PKCE, then stores the tokens encrypted', async () => {
    const stub = stubFetch([['POST /login/oauth/access_token', tokenGrant()], ['GET /user', user]]);
    const t = await makeApp(stub.fn);
    const { authorizeUrl, location } = await authorize(t);

    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(authorizeUrl.searchParams.get('client_id')).toBe('Iv1.test');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location).toBe('/github-connected.html?status=connected');

    const exchange = stub.calls.find((c) => c.url === '/login/oauth/access_token')!.body as Record<string, string>;
    expect(exchange).toMatchObject({ client_id: 'Iv1.test', client_secret: 'app-secret', code: 'the-code' });
    expect(createHash('sha256').update(exchange.code_verifier).digest('base64url')).toBe(authorizeUrl.searchParams.get('code_challenge'));

    const list = await t.as(ALICE, { url: '/api/github/credentials' });
    expect(list.json().credentials).toEqual([expect.objectContaining({ domain: 'github.com', login: 'alice-gh' })]);
    expect(list.body).not.toContain(TOKEN);
    const raw = t.db.prepare('SELECT token_enc, refresh_enc FROM github_credentials').get() as { token_enc: Uint8Array; refresh_enc: Uint8Array };
    expect(Buffer.from(raw.token_enc).toString('latin1')).not.toContain(TOKEN);
    expect(Buffer.from(raw.refresh_enc).toString('latin1')).not.toContain(REFRESH);

    // Other users have no credential.
    expect((await t.as('bob@example.com', { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it("refuses a state that belongs to another user (login CSRF), and states are single-use", async () => {
    const stub = stubFetch([['POST /login/oauth/access_token', tokenGrant()], ['GET /user', user]]);
    const t = await makeApp(stub.fn);
    const { location, state } = await authorize(t, ALICE, 'mallory@example.com');
    expect(location).toBe('/github-connected.html?status=expired');
    expect(stub.calls).toEqual([]);

    const replay = await t.as('mallory@example.com', { url: `/api/github/callback?code=x&state=${state}` });
    expect(replay.headers.location).toBe('/github-connected.html?status=expired');
    expect((await t.as(ALICE, { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it('reports a declined authorization and a failed exchange', async () => {
    const t = await makeApp(stubFetch([['POST /login/oauth/access_token', () => ({ body: { error: 'bad_verification_code' } })]]).fn);
    const denied = await t.as(ALICE, { url: '/api/github/callback?error=access_denied&state=x' });
    expect(denied.headers.location).toBe('/github-connected.html?status=denied');
    expect((await authorize(t)).location).toBe('/github-connected.html?status=expired');
  });

  it('rejects unknown domains', async () => {
    const t = await makeApp(stubFetch([]).fn);
    expect((await t.as(ALICE, { url: '/api/github/connect/evil.example' })).statusCode).toBe(400);
  });

  it('answers 503 when no GitHub App is configured', async () => {
    const t = await makeApp(stubFetch([]).fn, undefined, null);
    expect((await t.as(ALICE, { url: '/api/github/app' })).json()).toEqual({ configured: false, installUrl: null });
    expect((await t.as(ALICE, { url: '/api/github/connect/github.com' })).statusCode).toBe(503);
  });

  it('exposes the install link', async () => {
    const t = await makeApp(stubFetch([]).fn);
    expect((await t.as(ALICE, { url: '/api/github/app' })).json()).toEqual({
      configured: true,
      installUrl: 'https://github.com/apps/flowstate-test/installations/new',
    });
  });

  it('answers 401 github_not_connected when not connected', async () => {
    const t = await makeApp(stubFetch([]).fn);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('github_not_connected');
  });

  it('refreshes an expiring token once for concurrent requests', async () => {
    let refreshes = 0;
    const t = await connected(
      [['GET /repos/acme/app', ({ headers }) => ({ body: { id: 1, name: 'app', auth: headers.get('authorization') } })]],
      ({ body }) => {
        const b = body as Record<string, string>;
        if (b.grant_type !== 'refresh_token') return tokenGrant({ expires_in: 60 })(); // inside the refresh margin
        expect(b.refresh_token).toBe(REFRESH);
        refreshes++;
        return tokenGrant({ access_token: 'ghu_new', refresh_token: 'ghr_new' })();
      },
    );
    const [a, b] = await Promise.all([
      t.as(ALICE, { url: '/api/github/github.com/repos/acme/app' }),
      t.as(ALICE, { url: '/api/github/github.com/repos/acme/app' }),
    ]);
    expect(refreshes).toBe(1);
    expect(a.json().auth).toBe('Bearer ghu_new');
    expect(b.json().auth).toBe('Bearer ghu_new');
    // The new token lasts 8h: no further refresh.
    await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app' });
    expect(refreshes).toBe(1);
  });

  it('forgets the connection when the refresh token is rejected', async () => {
    const t = await connected([], ({ body }) =>
      (body as Record<string, string>).grant_type === 'refresh_token'
        ? { body: { error: 'bad_refresh_token' } }
        : tokenGrant({ expires_in: 60 })(),
    );
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('github_not_connected');
    expect((await t.as(ALICE, { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it('forgets the connection when GitHub rejects the token', async () => {
    const t = await connected([['GET /repos/acme/app/branches', () => ({ status: 401, body: { message: 'Bad credentials' } })]]);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos/acme/app/branches' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'github_unauthorized', message: 'Bad credentials' });
    expect((await t.as(ALICE, { url: '/api/github/credentials' })).json().credentials).toEqual([]);
  });

  it('disconnects, revoking the token on GitHub', async () => {
    const t = await connected([
      ['DELETE /applications/Iv1.test/token', ({ headers, body }) => {
        expect(headers.get('authorization')).toBe(`Basic ${Buffer.from('Iv1.test:app-secret').toString('base64')}`);
        expect(body).toEqual({ access_token: TOKEN });
        return { status: 204 };
      }],
    ]);
    expect((await t.as(ALICE, { method: 'DELETE', url: '/api/github/credentials/github.com' })).statusCode).toBe(204);
    expect(t.stub.calls.some((c) => c.method === 'DELETE')).toBe(true);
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

  it('lists repositories from every installation the user can reach, newest first', async () => {
    const repo = (id: number, full: string, updated: string) => ({
      id, name: full.split('/')[1], full_name: full, description: null, private: true, default_branch: 'main',
      owner: { login: full.split('/')[0], type: 'User' }, updated_at: updated,
    });
    const t = await connected([
      ['GET /user/installations', () => ({ body: { total_count: 2, installations: [{ id: 11 }, { id: 22 }] } })],
      ['GET /user/installations/11/repositories', () => ({ body: { repositories: [repo(1, 'alice/old', '2026-01-01T00:00:00Z')] } })],
      ['GET /user/installations/22/repositories', () => ({ body: { repositories: [repo(2, 'acme/new', '2026-12-01T00:00:00Z')] } })],
    ]);
    const res = await t.as(ALICE, { url: '/api/github/github.com/repos' });
    expect(res.statusCode).toBe(200);
    expect(res.json().repos.map((r: { full_name: string }) => r.full_name)).toEqual(['acme/new', 'alice/old']);
    expect(res.json().hasNext).toBe(false);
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
    // Only the connection setup reached GitHub.
    expect(t.stub.calls.map((c) => c.url)).toEqual(['/login/oauth/access_token', '/user']);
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

  describe('pull requests', () => {
    const NEW = 'threat-model/app-20261210';
    const pr = (extra: object = {}) => ({ pullRequest: { branch: NEW, title: 'Update threat model', body: 'Why', ...extra } });
    const prRoutes = (over: Routes = []): Routes => [
      ...over,
      ['GET /repos/acme/app/contents/.threat-models/app.yaml', () => ({ body: { type: 'file', sha: 'old-sha', content: '' } })],
      ['GET /repos/acme/app/git/ref/heads/main', () => ({ body: { object: { sha: 'base-head' } } })],
      ['POST /repos/acme/app/git/refs', ({ body }) => {
        expect(body).toEqual({ ref: `refs/heads/${NEW}`, sha: 'base-head' });
        return { status: 201, body: {} };
      }],
      ['PUT /repos/acme/app/contents/.threat-models/app.yaml', ({ body }) => {
        expect(body).toMatchObject({ sha: 'old-sha', branch: NEW });
        return { body: { content: { sha: 'new-sha' }, commit: { sha: 'commit-pr' } } };
      }],
      ['POST /repos/acme/app/pulls', ({ body }) => {
        expect(body).toEqual({ title: 'Update threat model', head: NEW, base: 'main', body: 'Why', draft: true });
        return { status: 201, body: { number: 7, html_url: 'https://evil.example/x' } };
      }],
    ];
    const newModel = async (t: TestApp) =>
      (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json<ModelDetail>();

    it('commits to a new branch, opens the pull request and links the model to the branch', async () => {
      const t = await connected(prRoutes());
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr({ draft: true })) });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        commitSha: 'commit-pr',
        pullRequest: { number: 7, url: 'https://github.com/acme/app/pull/7' },
        model: { github: { branch: NEW, sha: 'new-sha', pullRequest: 7 } },
      });
      expect(res.json().pullRequestError).toBeUndefined();
    });

    it('keeps the pull request on later commits to the same branch', async () => {
      const t = await connected([
        ['PUT /repos/acme/app/contents/.threat-models/app.yaml', ({ body }) => {
          const b = body as { branch: string };
          return { body: { content: { sha: `sha-${b.branch}` }, commit: { sha: 'c' } } };
        }],
        ...prRoutes(),
      ]);
      const model = await newModel(t);
      const first = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr({ draft: true })) });
      const linked = first.json().model;
      const again = await t.as(ALICE, {
        method: 'POST',
        url: `/api/models/${model.id}/github/commit`,
        payload: commitBody(model, { branch: NEW, sha: linked.github.sha, baseVersion: linked.version }),
      });
      expect(again.statusCode).toBe(200);
      expect(again.json().model.github).toMatchObject({ branch: NEW, pullRequest: 7 });
      // Committing somewhere else drops it.
      const elsewhere = await t.as(ALICE, {
        method: 'POST',
        url: `/api/models/${model.id}/github/commit`,
        payload: commitBody(model, { branch: 'main', baseVersion: again.json().model.version }),
      });
      expect(elsewhere.json().model.github.pullRequest).toBeUndefined();
    });

    it('refuses when the branch already exists, before committing', async () => {
      const t = await connected(prRoutes([['POST /repos/acme/app/git/refs', () => ({ status: 422, body: { message: 'Reference already exists' } })]]));
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr()) });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'github_conflict', message: `Branch ${NEW} already exists` });
      expect(t.stub.calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it('refuses before branching when the file changed on the base branch', async () => {
      const t = await connected(prRoutes([['GET /repos/acme/app/contents/.threat-models/app.yaml', () => ({ body: { type: 'file', sha: 'moved', content: '' } })]]));
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr()) });
      expect(res.statusCode).toBe(409);
      expect(t.stub.calls.some((c) => c.url.endsWith('/git/refs'))).toBe(false);
    });

    it('deletes the new branch when the commit fails', async () => {
      const t = await connected(
        prRoutes([
          ['PUT /repos/acme/app/contents/.threat-models/app.yaml', () => ({ status: 403, body: { message: 'Resource not accessible by integration' } })],
          [`DELETE /repos/acme/app/git/refs/heads/${NEW}`, () => ({ status: 204 })],
        ]),
      );
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr()) });
      expect(res.statusCode).toBe(403);
      expect(t.stub.calls.some((c) => c.method === 'DELETE' && c.url.endsWith(NEW))).toBe(true);
      expect((await t.as(ALICE, { url: `/api/models/${model.id}` })).json().github).toBeNull();
    });

    it('keeps the commit and reports the error when the pull request fails to open', async () => {
      const t = await connected(prRoutes([['POST /repos/acme/app/pulls', () => ({ status: 403, body: { message: 'Resource not accessible by integration' } })]]));
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr()) });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ pullRequestError: 'Resource not accessible by integration', model: { github: { branch: NEW } } });
      expect(res.json().pullRequest).toBeUndefined();
      expect(res.json().model.github.pullRequest).toBeUndefined();
    });

    it('refuses a new branch equal to the base branch', async () => {
      const t = await connected();
      const model = await newModel(t);
      const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/github/commit`, payload: commitBody(model, pr({ branch: 'main' })) });
      expect(res.statusCode).toBe(400);
    });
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
    expect(t.stub.calls).toHaveLength(2); // only the connection setup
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
