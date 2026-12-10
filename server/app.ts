import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import { decodeJwt } from 'jose';
import type { Config } from './config.ts';
import type { Authenticator } from './auth.ts';
import type { Db } from './db.ts';
import { CredentialStore, ModelStore, ShareStore } from './store.ts';
import { CSRF_HEADER, CSRF_VALUE, HttpError, sendError } from './http.ts';
import { registerModelRoutes } from './routes/models.ts';
import { registerGitHubRoutes } from './routes/github.ts';
import type { FetchFn } from './github.ts';
import { GitHubAppAuth } from './githubApp.ts';
import Anthropic from '@anthropic-ai/sdk';
import { registerAssistantRoutes } from './routes/assistant.ts';
import type { AssistantSettings, MessagesClient } from './assistant/agent.ts';
import type { MeResponse } from '@shared/api';

export interface AppDeps {
  cfg: Pick<Config, 'webRoot' | 'logLevel'> & Partial<Pick<Config, 'githubApp' | 'assistant'>>;
  db: Db;
  secretKey: Buffer;
  authenticate: Authenticator;
  /** Injected in tests to stub GitHub. */
  fetchFn?: FetchFn;
  /** Injected in tests to script Claude's replies. */
  messagesClient?: MessagesClient;
  /** Requests per user per minute (default 600: autosave is at most ~1/s). */
  rateLimitPerMinute?: number;
  /** Rate-limit bucket for a request; tests override it. */
  rateLimitKey?: (req: FastifyRequest) => string;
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

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Rate-limit bucket. This runs before authentication (so JWT verification is
 * throttled too), so it reads the email claim without verifying it; the token
 * is verified right after. Only traffic that came through Access reaches the
 * origin, and everything arrives from the Tunnel connector's address, so the
 * claim is the useful key and the IP is only a fallback.
 */
function accessRateLimitKey(req: FastifyRequest): string {
  const token = req.headers['cf-access-jwt-assertion'];
  if (typeof token === 'string') {
    try {
      const email = decodeJwt(token).email;
      if (typeof email === 'string') return `user:${email.toLowerCase()}`;
    } catch {
      // Malformed token: falls back to the IP and fails verification next.
    }
  }
  return `ip:${req.ip}`;
}

/** The Claude client and settings, or null when no API key is configured. */
function assistantFor(deps: AppDeps): { client: MessagesClient; settings: AssistantSettings } | null {
  const cfg = deps.cfg.assistant;
  if (!cfg && !deps.messagesClient) return null;
  const settings: AssistantSettings = { model: cfg?.model ?? 'claude-opus-5-5', effort: cfg?.effort ?? 'medium' };
  if (deps.messagesClient) return { client: deps.messagesClient, settings };
  const sdk = new Anthropic({ apiKey: cfg!.apiKey });
  return { client: { create: (params, options) => sdk.beta.messages.create(params, options) }, settings };
}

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
    reply.headers(SECURITY_HEADERS);
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  // Throttles every route, including the JWT verification in the auth hook below.
  await app.register(rateLimit, {
    global: true,
    hook: 'onRequest',
    max: deps.rateLimitPerMinute ?? 600,
    timeWindow: '1 minute',
    keyGenerator: deps.rateLimitKey ?? accessRateLimitKey,
    allowList: (req) => req.url === '/healthz',
  });

  // Unauthenticated liveness for the container healthcheck; reveals nothing.
  app.get('/healthz', { logLevel: 'warn' }, async () => ({ ok: true }));

  // Authentication runs in preParsing: after the rate limiter (which
  // @fastify/rate-limit attaches as a per-route onRequest hook, and those run
  // after app-level onRequest hooks) but before any request body is parsed.
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (req.url === '/healthz') return payload;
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
    return payload;
  });

  app.setErrorHandler((err, _req, reply) => sendError(reply, err));


  const models = new ModelStore(deps.db);
  const shares = new ShareStore(deps.db);
  const credentials = new CredentialStore(deps.db, deps.secretKey);

  app.get('/api/me', async (req): Promise<MeResponse> => ({ email: req.userEmail }));
  registerModelRoutes(app, models, shares);
  const appAuth = new GitHubAppAuth(deps.cfg.githubApp ?? null, credentials, deps.fetchFn);
  registerGitHubRoutes(app, models, credentials, appAuth, deps.fetchFn);

  registerAssistantRoutes(app, {
    db: deps.db,
    models,
    credentials,
    appAuth,
    fetchFn: deps.fetchFn ?? fetch,
    assistant: assistantFor(deps),
    securityHeaders: SECURITY_HEADERS,
  });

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
