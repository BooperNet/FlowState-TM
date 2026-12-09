import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { loadConfig, parseSecretKey, type Config } from './config.ts';
import { makeAuthenticator } from './auth.ts';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';

/** Dev mode keeps a generated key in the data dir so stored tokens survive restarts. */
function devSecretKey(cfg: Config): Buffer {
  const file = join(cfg.dataDir, 'dev-secret.key');
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
  return parseSecretKey(readFileSync(file, 'utf8').trim());
}

// The data dir holds models and encrypted tokens: keep every file owner-only.
process.umask(0o077);

const cfg = loadConfig();
const db = openDb(cfg.dataDir);
const secretKey = cfg.secretKey ?? devSecretKey(cfg);
const app = await buildApp({ cfg, db, secretKey, authenticate: makeAuthenticator(cfg.auth) });

if (cfg.auth.mode === 'dev') app.log.warn('AUTH_MODE=dev: Cloudflare Access verification is DISABLED');
if (!cfg.webRoot) app.log.info('WEB_ROOT is empty: serving the API only');

await app.listen({ host: cfg.host, port: cfg.port });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, async () => {
    await app.close();
    db.close();
    process.exit(0);
  });
}
