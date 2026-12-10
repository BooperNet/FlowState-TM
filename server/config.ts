import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type AuthConfig =
  | { mode: 'access'; teamDomain: string; audience: string; allowedEmails: Set<string> }
  | { mode: 'dev'; email: string };

/**
 * GitHub App used to act on GitHub as the signed-in user (user access
 * tokens). Null when not configured: GitHub features then answer 503.
 */
export interface GitHubAppConfig {
  clientId: string;
  clientSecret: string;
  /** App slug from github.com/apps/<slug>, for the install link. */
  slug: string;
  /** Sent as redirect_uri when set; otherwise GitHub uses the App's first callback URL. */
  redirectUri: string | null;
}

/** Claude API access for the assistant tab. Null when no API key is set: the tab then says so. */
export interface AssistantConfig {
  apiKey: string;
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface Config {
  host: string;
  port: number;
  auth: AuthConfig;
  /** Directory holding the SQLite database (and the dev secret key). */
  dataDir: string;
  /**
   * 32-byte key used to encrypt GitHub tokens at rest. Null in dev mode until
   * main.ts generates or loads one from dataDir.
   */
  secretKey: Buffer | null;
  githubApp: GitHubAppConfig | null;
  assistant: AssistantConfig | null;
  /** Built web client. Null disables static serving (API-only, e.g. `vite dev`). */
  webRoot: string | null;
  logLevel: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`missing required env ${name}`);
  return v;
}

/** Read NAME, or the file at NAME_FILE (for Podman secrets). */
function fromEnvOrFile(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const file = env[`${name}_FILE`]?.trim();
  if (file) return readFileSync(file, 'utf8').trim();
  return env[name]?.trim() || undefined;
}

export function parseSecretKey(value: string): Buffer {
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('SECRET_KEY must be 32 bytes, base64-encoded');
  return key;
}

function loadGitHubApp(env: NodeJS.ProcessEnv): GitHubAppConfig | null {
  const clientId = fromEnvOrFile(env, 'GITHUB_APP_CLIENT_ID');
  const clientSecret = fromEnvOrFile(env, 'GITHUB_APP_CLIENT_SECRET');
  const slug = env.GITHUB_APP_SLUG?.trim();
  if (!clientId && !clientSecret && !slug) return null;
  if (!clientId || !clientSecret || !slug) {
    throw new Error('GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG must be set together');
  }
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) throw new Error('GITHUB_APP_SLUG must be the app slug from github.com/apps/<slug>');
  const redirectUri = env.GITHUB_APP_REDIRECT_URI?.trim() || null;
  if (redirectUri && !/^https?:\/\//.test(redirectUri)) throw new Error('GITHUB_APP_REDIRECT_URI must be an http(s) URL');
  return { clientId, clientSecret, slug, redirectUri };
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

function loadAssistant(env: NodeJS.ProcessEnv): AssistantConfig | null {
  const apiKey = fromEnvOrFile(env, 'ANTHROPIC_API_KEY');
  if (!apiKey) return null;
  const model = env.ASSISTANT_MODEL?.trim() || 'claude-opus-5-5';
  if (!/^[a-z0-9.-]{1,100}$/.test(model)) throw new Error('ASSISTANT_MODEL must be a Claude model id');
  const effort = (env.ASSISTANT_EFFORT?.trim() || 'medium') as AssistantConfig['effort'];
  if (!EFFORTS.includes(effort)) throw new Error(`ASSISTANT_EFFORT must be one of ${EFFORTS.join(', ')}`);
  return { apiKey, model, effort };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const host = env.HOST ?? '0.0.0.0';
  const mode = env.AUTH_MODE ?? 'access';

  let auth: AuthConfig;
  if (mode === 'dev') {
    // Dev mode skips Cloudflare Access. Only allowed on loopback, so it can't
    // be enabled by accident in the container (which binds 0.0.0.0).
    if (host !== '127.0.0.1' && host !== '::1') {
      throw new Error('AUTH_MODE=dev is only allowed with HOST=127.0.0.1');
    }
    auth = { mode: 'dev', email: (env.DEV_EMAIL ?? 'dev@localhost').toLowerCase() };
  } else if (mode === 'access') {
    const allowed = (fromEnvOrFile(env, 'ALLOWED_EMAILS') ?? '')
      .split(/[\s,]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (allowed.length === 0) throw new Error('ALLOWED_EMAILS is empty');
    const audience = fromEnvOrFile(env, 'CF_ACCESS_AUD');
    if (!audience) throw new Error('missing required env CF_ACCESS_AUD');
    auth = {
      mode: 'access',
      teamDomain: required(env, 'CF_ACCESS_TEAM_DOMAIN').replace(/^https?:\/\//, '').replace(/\/$/, ''),
      audience,
      allowedEmails: new Set(allowed),
    };
  } else {
    throw new Error(`unknown AUTH_MODE ${mode}`);
  }

  const secret = fromEnvOrFile(env, 'SECRET_KEY');
  if (!secret && auth.mode === 'access') throw new Error('missing required env SECRET_KEY');

  const githubApp = loadGitHubApp(env);
  const assistant = loadAssistant(env);

  const webRoot = env.WEB_ROOT === '' ? null : resolve(env.WEB_ROOT ?? 'dist/web');

  return {
    host,
    port: Number(env.PORT ?? 8080),
    auth,
    dataDir: resolve(env.DATA_DIR ?? '.data'),
    secretKey: secret ? parseSecretKey(secret) : null,
    githubApp,
    assistant,
    webRoot,
    logLevel: env.LOG_LEVEL ?? 'info',
  };
}
