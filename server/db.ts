import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Ordered schema migrations. Each entry runs once, tracked by
 * `PRAGMA user_version`. Append only; never edit a shipped migration.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE models (
    id          TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    name        TEXT NOT NULL,
    content     TEXT NOT NULL,
    version     INTEGER NOT NULL,
    github      TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX models_owner_updated ON models (owner, updated_at DESC);

  CREATE TABLE shares (
    token       TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    model_id    TEXT,
    name        TEXT NOT NULL,
    content     TEXT NOT NULL,
    github      TEXT,
    created_at  INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE github_credentials (
    owner       TEXT NOT NULL,
    domain      TEXT NOT NULL,
    login       TEXT NOT NULL,
    token_enc   BLOB NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (owner, domain)
  ) STRICT;
  `,
  // GitHub App user tokens replace pasted PATs. Stored PATs are dropped:
  // users reconnect through the App.
  `
  DELETE FROM github_credentials;
  ALTER TABLE github_credentials ADD COLUMN refresh_enc BLOB;
  ALTER TABLE github_credentials ADD COLUMN expires_at INTEGER;
  ALTER TABLE github_credentials ADD COLUMN refresh_expires_at INTEGER;

  CREATE TABLE github_oauth_states (
    state       TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    domain      TEXT NOT NULL,
    verifier    TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  ) STRICT;
  `,
  // Assistant conversations, one thread per model at a time. `messages` is
  // the Claude API transcript (replayed unchanged); `items` is what the chat shows.
  `
  CREATE TABLE assistant_conversations (
    id          TEXT PRIMARY KEY,
    owner       TEXT NOT NULL,
    model_id    TEXT NOT NULL REFERENCES models (id) ON DELETE CASCADE,
    messages    TEXT NOT NULL,
    items       TEXT NOT NULL,
    grants      TEXT NOT NULL,
    pending     TEXT,
    model_hash  TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX assistant_conversations_model ON assistant_conversations (owner, model_id, updated_at DESC);
  `,
];

export type Db = DatabaseSync;

/** Open (or create) the database. Pass ':memory:' for tests. */
export function openDb(location: string): Db {
  let path = location;
  if (location !== ':memory:') {
    mkdirSync(location, { recursive: true, mode: 0o700 });
    path = join(location, 'flowstate.db');
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/** Run fn inside a transaction (node:sqlite has no helper for this). */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
