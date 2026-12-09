import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import type { Config } from './config.ts';
import type { Authenticator } from './auth.ts';
import type { Db } from './db.ts';
import { CredentialStore, ModelStore, ShareStore } from './store.ts';
import { CSRF_HEADER, CSRF_VALUE, HttpError, sendError } from './http.ts';
import { registerModelRoutes } from './routes/models.ts';
import { registerGitHubRoutes } from './routes/github.ts';
import type { FetchFn } from './github.ts';
import type { MeResponse } from '@shared/api';

export interface AppDeps {
  cfg: Pick<Config, 'webRoot' | 'logLevel'>;
  db: Db;
  secretKey: Buffer;
  authenticate: Authenticator;
  /** Injected in tests to stub GitHub. */
  fetchFn?: FetchFn;
  /** Requests per user per minute (default 600: autosave is at most ~1/s). */
  rateLimitPerMinute?: number;
  logger?: boolean;
}

// No 'unsafe-eval': the schema validator is precompiled. Inline styles come
// from React Flow and component style props.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    // Never log headers: they carry the Access JWT.
    logger:
      deps.logger === false
        ? false
        : {
            level: deps.cfg.logLevel,
            serializers: { req: (req: FastifyRequest) => ({ method: req.method, url: req.url.split('?')[0] }) },
          },
    trustProxy: false,
    bodyLimit: 3 * 1024 * 1024,
  });
  app.decorateRequest('userEmail', '');

  app.addHook('onSend', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  // Unauthenticated liveness for the container healthcheck; reveals nothing.
  app.get('/healthz', { logLevel: 'warn' }, async () => ({ ok: true }));

  app.addHook('onRequest', async (req) => {
    if (req.url === '/healthz') return;
    const result = await deps.authenticate(req.headers);
    if (!result.ok) {
      req.log.warn({ reason: result.reason }, 'auth rejected');
      throw new HttpError(403, 'forbidden');
    }
    req.userEmail = result.email;

    // CSRF: browsers can't attach a custom header cross-site without a CORS
    // preflight, and this server never answers preflights.
    if (req.url.startsWith('/api/') && !SAFE_METHODS.has(req.method) && req.headers[CSRF_HEADER] !== CSRF_VALUE) {
      throw new HttpError(403, 'csrf', `missing ${CSRF_HEADER} header`);
    }
  });

  app.setErrorHandler((err, _req, reply) => sendError(reply, err));

  // Per-user limit, applied after authentication. Everything arrives from the
  // Tunnel connector's address, so the verified identity is the only useful key.
  await app.register(rateLimit, {
    global: true,
    hook: 'preHandler',
    max: deps.rateLimitPerMinute ?? 600,
    timeWindow: '1 minute',
    keyGenerator: (req) => req.userEmail || req.ip,
  });

  const models = new ModelStore(deps.db);
  const shares = new ShareStore(deps.db);
  const credentials = new CredentialStore(deps.db, deps.secretKey);

  app.get('/api/me', async (req): Promise<MeResponse> => ({ email: req.userEmail }));
  registerModelRoutes(app, models, shares);
  registerGitHubRoutes(app, models, credentials, deps.fetchFn);

  const webRoot = deps.cfg.webRoot;
  if (webRoot) {
    await app.register(fastifyStatic, {
      root: webRoot,
      index: 'index.html',
      wildcard: true,
      setHeaders: (res, path) => {
        // Vite emits content-hashed names under assets/; everything else may change.
        res.header('Cache-Control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }

  // Client-side routes (/m/:id, /s/:token, ...) all serve the SPA shell.
  app.setNotFoundHandler((req, reply) => {
    if (webRoot && req.method === 'GET' && !req.url.startsWith('/api/')) {
      return reply.header('Cache-Control', 'no-cache').sendFile('index.html', webRoot);
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  return app;
}
