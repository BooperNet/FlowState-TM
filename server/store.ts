import type { Db } from './db.ts';
import { transaction } from './db.ts';
import { randomId, seal, open } from './crypto.ts';
import type { GitHubMetadata } from '@shared/github/types';
import type { GitHubCredentialInfo, ModelDetail, ModelSummary } from '@shared/api';

interface ModelRow {
  id: string;
  owner: string;
  name: string;
  content: string;
  version: number;
  github: string | null;
  created_at: number;
  updated_at: number;
}

const SUMMARY_COLUMNS = 'id, name, version, github, created_at, updated_at';

function toSummary(row: Omit<ModelRow, 'owner' | 'content'>): ModelSummary {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    github: row.github ? (JSON.parse(row.github) as GitHubMetadata) : null,
  };
}

function toDetail(row: ModelRow): ModelDetail {
  return { ...toSummary(row), content: row.content };
}

export type UpdateResult =
  | { ok: true; version: number; updatedAt: number; name: string }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'conflict'; current: ModelDetail };

/**
 * Threat models, scoped by owner on every query: one user can never read or
 * write another user's rows, whatever id they send.
 */
export class ModelStore {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  list(owner: string): ModelSummary[] {
    const rows = this.db
      .prepare(`SELECT ${SUMMARY_COLUMNS} FROM models WHERE owner = ? ORDER BY updated_at DESC`)
      .all(owner) as unknown as ModelRow[];
    return rows.map(toSummary);
  }

  get(owner: string, id: string): ModelDetail | null {
    const row = this.db.prepare('SELECT * FROM models WHERE owner = ? AND id = ?').get(owner, id) as ModelRow | undefined;
    return row ? toDetail(row) : null;
  }

  create(owner: string, input: { name: string; content: string; github?: GitHubMetadata | null }): ModelDetail {
    const now = this.now();
    const row: ModelRow = {
      id: randomId(),
      owner,
      name: input.name,
      content: input.content,
      version: 1,
      github: input.github ? JSON.stringify(input.github) : null,
      created_at: now,
      updated_at: now,
    };
    this.db
      .prepare('INSERT INTO models (id, owner, name, content, version, github, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.owner, row.name, row.content, row.version, row.github, row.created_at, row.updated_at);
    return toDetail(row);
  }

  /**
   * Compare-and-swap on version. `github: undefined` keeps the stored
   * metadata; `null` clears it.
   */
  update(
    owner: string,
    id: string,
    input: { name: string; content: string; baseVersion: number; github?: GitHubMetadata | null },
  ): UpdateResult {
    return transaction(this.db, () => {
      const current = this.get(owner, id);
      if (!current) return { ok: false, reason: 'not_found' } as const;
      if (current.version !== input.baseVersion) return { ok: false, reason: 'conflict', current } as const;

      const version = current.version + 1;
      const updatedAt = Math.max(this.now(), current.updatedAt);
      const github = input.github === undefined ? current.github : input.github;
      this.db
        .prepare('UPDATE models SET name = ?, content = ?, version = ?, github = ?, updated_at = ? WHERE owner = ? AND id = ?')
        .run(input.name, input.content, version, github ? JSON.stringify(github) : null, updatedAt, owner, id);
      return { ok: true, version, updatedAt, name: input.name } as const;
    });
  }

  /** Replace only the GitHub link, bumping the version. Used after a commit raced with a save. */
  setGithub(owner: string, id: string, github: GitHubMetadata): void {
    this.db
      .prepare('UPDATE models SET github = ?, version = version + 1, updated_at = MAX(updated_at, ?) WHERE owner = ? AND id = ?')
      .run(JSON.stringify(github), this.now(), owner, id);
  }

  delete(owner: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM models WHERE owner = ? AND id = ?').run(owner, id).changes) > 0;
  }
}

interface ShareRow {
  token: string;
  owner: string;
  model_id: string | null;
  name: string;
  content: string;
  github: string | null;
  created_at: number;
}

export interface ShareSnapshot {
  name: string;
  content: string;
  github: GitHubMetadata | null;
  sharedBy: string;
  createdAt: number;
}

/**
 * Share links are immutable snapshots. Anyone allowed into the app can open a
 * link and gets their own copy; the sharer's model is never exposed live.
 */
export class ShareStore {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  create(owner: string, model: ModelDetail): string {
    const token = randomId(24);
    this.db
      .prepare('INSERT INTO shares (token, owner, model_id, name, content, github, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(token, owner, model.id, model.name, model.content, model.github ? JSON.stringify(model.github) : null, this.now());
    return token;
  }

  get(token: string): ShareSnapshot | null {
    const row = this.db.prepare('SELECT * FROM shares WHERE token = ?').get(token) as ShareRow | undefined;
    if (!row) return null;
    return {
      name: row.name,
      content: row.content,
      github: row.github ? (JSON.parse(row.github) as GitHubMetadata) : null,
      sharedBy: row.owner,
      createdAt: row.created_at,
    };
  }
}

interface CredentialRow {
  owner: string;
  domain: string;
  login: string;
  token_enc: Uint8Array;
  refresh_enc: Uint8Array | null;
  expires_at: number | null;
  refresh_expires_at: number | null;
  created_at: number;
}

/** A GitHub App user access token and, when the App expires tokens, its refresh token. */
export interface GitHubTokens {
  accessToken: string;
  /** ms epoch; null when the App doesn't expire tokens. */
  expiresAt: number | null;
  refreshToken: string | null;
  refreshExpiresAt: number | null;
}

/** OAuth `state` values live this long between /connect and /callback. */
export const OAUTH_STATE_TTL_MS = 10 * 60_000;

/** GitHub tokens, encrypted at rest and never returned to the browser. */
export class CredentialStore {
  private readonly db: Db;
  private readonly key: Buffer;
  private readonly now: () => number;

  constructor(db: Db, key: Buffer, now: () => number = Date.now) {
    this.db = db;
    this.key = key;
    this.now = now;
  }

  private aad(kind: 'token' | 'refresh', owner: string, domain: string): string {
    return `github-${kind}\n${owner}\n${domain}`;
  }

  list(owner: string): GitHubCredentialInfo[] {
    const rows = this.db
      .prepare('SELECT domain, login, created_at FROM github_credentials WHERE owner = ? ORDER BY domain')
      .all(owner) as unknown as CredentialRow[];
    return rows.map((r) => ({ domain: r.domain, login: r.login, createdAt: r.created_at }));
  }

  /** Store tokens from a new authorization. */
  put(owner: string, domain: string, login: string, tokens: GitHubTokens): GitHubCredentialInfo {
    const createdAt = this.now();
    this.db
      .prepare(
        `INSERT INTO github_credentials (owner, domain, login, token_enc, refresh_enc, expires_at, refresh_expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner, domain) DO UPDATE SET login = excluded.login, token_enc = excluded.token_enc,
           refresh_enc = excluded.refresh_enc, expires_at = excluded.expires_at,
           refresh_expires_at = excluded.refresh_expires_at, created_at = excluded.created_at`,
      )
      .run(owner, domain, login, ...this.sealTokens(owner, domain, tokens), createdAt);
    return { domain, login, createdAt };
  }

  /** Replace the tokens after a refresh, keeping login and createdAt. */
  updateTokens(owner: string, domain: string, tokens: GitHubTokens): void {
    this.db
      .prepare(
        'UPDATE github_credentials SET token_enc = ?, refresh_enc = ?, expires_at = ?, refresh_expires_at = ? WHERE owner = ? AND domain = ?',
      )
      .run(...this.sealTokens(owner, domain, tokens), owner, domain);
  }

  private sealTokens(owner: string, domain: string, t: GitHubTokens): [Buffer, Buffer | null, number | null, number | null] {
    return [
      seal(this.key, t.accessToken, this.aad('token', owner, domain)),
      t.refreshToken ? seal(this.key, t.refreshToken, this.aad('refresh', owner, domain)) : null,
      t.expiresAt,
      t.refreshExpiresAt,
    ];
  }

  getTokens(owner: string, domain: string): GitHubTokens | null {
    const row = this.db
      .prepare('SELECT token_enc, refresh_enc, expires_at, refresh_expires_at FROM github_credentials WHERE owner = ? AND domain = ?')
      .get(owner, domain) as Pick<CredentialRow, 'token_enc' | 'refresh_enc' | 'expires_at' | 'refresh_expires_at'> | undefined;
    if (!row) return null;
    return {
      accessToken: open(this.key, row.token_enc, this.aad('token', owner, domain)),
      refreshToken: row.refresh_enc ? open(this.key, row.refresh_enc, this.aad('refresh', owner, domain)) : null,
      expiresAt: row.expires_at,
      refreshExpiresAt: row.refresh_expires_at,
    };
  }

  delete(owner: string, domain: string): boolean {
    return Number(this.db.prepare('DELETE FROM github_credentials WHERE owner = ? AND domain = ?').run(owner, domain).changes) > 0;
  }

  // ── OAuth state (login CSRF + PKCE verifier) ──────────────────────────────

  createState(owner: string, domain: string, verifier: string): string {
    const state = randomId(24);
    const now = this.now();
    this.db.prepare('DELETE FROM github_oauth_states WHERE created_at < ?').run(now - OAUTH_STATE_TTL_MS);
    this.db
      .prepare('INSERT INTO github_oauth_states (state, owner, domain, verifier, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(state, owner, domain, verifier, now);
    return state;
  }

  /** One-time: returns the state's domain and verifier if it belongs to `owner` and hasn't expired. */
  consumeState(owner: string, state: string): { domain: string; verifier: string } | null {
    return transaction(this.db, () => {
      const row = this.db.prepare('SELECT owner, domain, verifier, created_at FROM github_oauth_states WHERE state = ?').get(state) as
        | { owner: string; domain: string; verifier: string; created_at: number }
        | undefined;
      if (!row) return null;
      this.db.prepare('DELETE FROM github_oauth_states WHERE state = ?').run(state);
      if (row.owner !== owner || row.created_at < this.now() - OAUTH_STATE_TTL_MS) return null;
      return { domain: row.domain, verifier: row.verifier };
    });
  }
}
