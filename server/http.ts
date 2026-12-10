import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { isValidDomain } from '@shared/github/domains';
import { GitHubApiError, GitHubInputError } from './github.ts';
import { InvalidModelError } from './yaml.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Verified identity (Access email, or DEV_EMAIL in dev mode). */
    userEmail: string;
  }
}

/** Header every state-changing API request must carry. See app.ts. */
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_VALUE = 'flowstate';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message?: string, extra: Record<string, unknown> = {}) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, 'bad_request', z.prettifyError(result.error));
  }
  return result.data;
}

/** Map known errors to JSON responses; anything else is a 500 with no detail. */
export function sendError(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof HttpError) {
    return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
  }
  if (err instanceof InvalidModelError) {
    return reply.code(422).send({ error: 'invalid_model', message: err.message });
  }
  if (err instanceof GitHubInputError) {
    return reply.code(400).send({ error: 'bad_request', message: err.message });
  }
  if (err instanceof GitHubApiError) {
    const map: Record<number, [number, string]> = {
      401: [401, 'github_unauthorized'],
      403: [403, 'github_forbidden'],
      404: [404, 'github_not_found'],
      409: [409, 'github_conflict'],
      422: [409, 'github_conflict'],
    };
    const [status, code] = map[err.status] ?? [502, 'github_error'];
    return reply.code(status).send({ error: code, message: err.message });
  }
  if (typeof err === 'object' && err !== null && 'statusCode' in err && err.statusCode === 429) {
    return reply.code(429).send({ error: 'rate_limited', message: 'Too many requests, slow down' });
  }
  if (typeof err === 'object' && err !== null && 'statusCode' in err && typeof err.statusCode === 'number' && err.statusCode < 500) {
    // Fastify's own client errors (bad JSON, body too large, wrong content type).
    const message = 'message' in err && typeof err.message === 'string' ? err.message : 'bad request';
    return reply.code(err.statusCode).send({ error: 'bad_request', message });
  }
  reply.log.error({ err }, 'unhandled error');
  return reply.code(500).send({ error: 'internal_error' });
}

// ── Shared schemas ───────────────────────────────────────────────────────────

const githubName = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).refine((s) => s !== '.' && s !== '..');

export const DomainSchema = z.string().refine(isValidDomain, 'unknown GitHub domain');

export const GitHubMetadataSchema = z.object({
  domain: DomainSchema,
  owner: githubName,
  repository: githubName,
  branch: z.string().min(1).max(255),
  path: z.string().min(1).max(1024),
  sha: z.string().max(100),
  loadedAt: z.number().int().nonnegative(),
  pullRequest: z.number().int().positive().optional(),
});

export const ModelIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
