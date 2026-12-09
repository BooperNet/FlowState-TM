import type { ApiErrorBody } from '@shared/api';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: ApiErrorBody | null;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message ?? body?.error ?? `Request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error ?? 'unknown';
    this.body = body;
  }
}

interface RequestOptions {
  body?: unknown;
  /** Survive page unload (used to flush the last autosave). */
  keepalive?: boolean;
  signal?: AbortSignal;
}

/**
 * JSON request to the FlowState API. Always sends the CSRF header the server
 * requires on writes; same-origin, so the Cloudflare Access cookie rides along.
 */
export async function api<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: {
      'X-Requested-With': 'flowstate',
      ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    keepalive: opts.keepalive,
    signal: opts.signal,
    credentials: 'same-origin',
  });
  if (!res.ok) {
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      // Not JSON (e.g. an Access login page after the session expired).
    }
    throw new ApiError(res.status, body);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Message suitable for a toast. */
export function errorMessage(err: unknown, fallback = 'Something went wrong'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
