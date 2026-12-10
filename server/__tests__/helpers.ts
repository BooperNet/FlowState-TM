import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { randomBytes } from 'node:crypto';
import { buildApp } from '../app.ts';
import { openDb, type Db } from '../db.ts';
import type { FetchFn } from '../github.ts';
import type { GitHubAppConfig } from '../config.ts';
import type { MessagesClient } from '../assistant/agent.ts';

export const TEST_GITHUB_APP: GitHubAppConfig = { clientId: 'Iv1.test', clientSecret: 'app-secret', slug: 'flowstate-test', redirectUri: null };

export const MODEL_YAML = `schema_version: '1.0'
name: Test Model
description: A model for tests

assets:
  - ref: data
    name: Data

components:
  - ref: web
    name: Web
    component_type: internal
    x: 0
    y: 0

controls:
  - ref: c1
    name: Control One
    status: To Do
    status_link: https://github.com/acme/app/issues/1
  - ref: c2
    name: Control Two
    status: To Do
    status_link: https://github.com/acme/app/issues/2
  - ref: c3
    name: Elsewhere
    status_link: https://github.com/other/repo/issues/9
`;

/** Identity comes from this header in tests, standing in for the Access JWT. */
export const USER_HEADER = 'x-test-user';

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  as: (user: string, opts: InjectOptions) => Promise<LightMyRequestResponse>;
}

export async function makeApp(
  fetchFn?: FetchFn,
  rateLimitPerMinute?: number,
  githubApp: GitHubAppConfig | null = TEST_GITHUB_APP,
  messagesClient?: MessagesClient,
): Promise<TestApp> {
  const db = openDb(':memory:');
  const app = await buildApp({
    cfg: { webRoot: null, logLevel: 'silent', githubApp },
    db,
    secretKey: randomBytes(32),
    logger: false,
    fetchFn,
    messagesClient,
    rateLimitPerMinute,
    rateLimitKey: (req) => String(req.headers[USER_HEADER] ?? req.ip),
    authenticate: async (headers) => {
      const user = headers[USER_HEADER];
      return typeof user === 'string' ? { ok: true, email: user } : { ok: false, reason: 'no user' };
    },
  });
  const as: TestApp['as'] = (user, opts) =>
    app.inject({ ...opts, headers: { [USER_HEADER]: user, 'x-requested-with': 'flowstate', ...opts.headers } });
  return { app, db, as };
}

type Handler = (req: { method: string; url: URL; body: unknown; headers: Headers }) => { status?: number; body?: unknown; headers?: Record<string, string> };

/** Minimal fetch stub: first matching `METHOD path-regex` wins; unmatched calls 404. */
export function stubFetch(routes: Array<[string, Handler]>) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fn: FetchFn = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: url.pathname + url.search, body });
    for (const [pattern, handler] of routes) {
      const [m, p] = pattern.split(' ');
      if (m === method && new RegExp(`^${p}$`).test(url.pathname)) {
        const res = handler({ method, url, body, headers: new Headers(init?.headers) });
        return new Response(res.body === undefined ? null : JSON.stringify(res.body), {
          status: res.status ?? 200,
          headers: { 'content-type': 'application/json', ...res.headers },
        });
      }
    }
    return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
  };
  return { fn, calls };
}
