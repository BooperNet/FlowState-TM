/**
 * GitHub App user authorization: the OAuth web flow (with PKCE), token
 * refresh, and revocation. FlowState acts as the signed-in user, limited to
 * the App's permissions and the repositories the App is installed on.
 *
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
 */
import { createHash } from 'node:crypto';
import type { GitHubAppConfig } from './config.ts';
import type { GitHubAppInfo, GitHubCredentialInfo } from '@shared/api';
import { API_BASE_URLS, getDefaultDomain, type GitHubDomain } from '@shared/github/domains';
import { randomId } from './crypto.ts';
import { GitHubClient, assertDomain, type FetchFn } from './github.ts';
import { HttpError } from './http.ts';
import type { CredentialStore, GitHubTokens } from './store.ts';

/** Refresh this long before the access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000;

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

/** The OAuth exchange failed in a way the user can fix by connecting again. */
export class GitHubAuthorizationError extends Error {}

const notConnected = (domain: string) =>
  new HttpError(401, 'github_not_connected', `GitHub is not connected for ${domain}`, { domain });

export class GitHubAppAuth {
  private readonly app: GitHubAppConfig | null;
  private readonly credentials: CredentialStore;
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;
  /** In-flight refreshes: refresh tokens are single-use, so concurrent requests share one. */
  private readonly refreshing = new Map<string, Promise<string>>();

  constructor(app: GitHubAppConfig | null, credentials: CredentialStore, fetchFn: FetchFn = fetch, now: () => number = Date.now) {
    this.app = app;
    this.credentials = credentials;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  info(): GitHubAppInfo {
    return this.app
      ? { configured: true, installUrl: `https://github.com/apps/${this.app.slug}/installations/new` }
      : { configured: false, installUrl: null };
  }

  private config(domain: string): GitHubAppConfig {
    // One App, registered on github.com. Enterprise hosts would each need their own.
    if (!this.app || domain !== getDefaultDomain()) {
      throw new HttpError(503, 'github_app_not_configured', `No GitHub App is configured for ${domain}`);
    }
    return this.app;
  }

  /** Start authorization: the URL to send the browser to. */
  authorizeUrl(owner: string, domain: string): string {
    assertDomain(domain);
    const app = this.config(domain);
    const verifier = randomId(32);
    const state = this.credentials.createState(owner, domain, verifier);
    const params = new URLSearchParams({
      client_id: app.clientId,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...(app.redirectUri ? { redirect_uri: app.redirectUri } : {}),
    });
    return `https://${domain}/login/oauth/authorize?${params}`;
  }

  /** Finish authorization: exchange the code, look up the login, store the tokens. */
  async completeAuthorization(owner: string, code: string, state: string): Promise<GitHubCredentialInfo> {
    const pending = this.credentials.consumeState(owner, state);
    if (!pending) throw new GitHubAuthorizationError('The sign-in link expired or was already used');
    const { domain, verifier } = pending;
    const app = this.config(domain);
    const tokens = await this.tokenRequest(domain, {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code,
      code_verifier: verifier,
      ...(app.redirectUri ? { redirect_uri: app.redirectUri } : {}),
    });
    const user = await new GitHubClient(tokens.accessToken, domain, this.fetchFn).getUser();
    return this.credentials.put(owner, domain, user.login, tokens);
  }

  /** A valid access token for the user, refreshed when close to expiry. */
  async accessToken(owner: string, domain: string): Promise<string> {
    const stored = this.credentials.getTokens(owner, domain);
    if (!stored) throw notConnected(domain);
    if (stored.expiresAt === null || stored.expiresAt - REFRESH_MARGIN_MS > this.now()) return stored.accessToken;

    const key = `${owner}\n${domain}`;
    let pending = this.refreshing.get(key);
    if (!pending) {
      pending = this.refresh(owner, domain, stored).finally(() => this.refreshing.delete(key));
      this.refreshing.set(key, pending);
    }
    return pending;
  }

  private async refresh(owner: string, domain: string, stored: GitHubTokens): Promise<string> {
    const usable = stored.refreshToken && (stored.refreshExpiresAt === null || stored.refreshExpiresAt > this.now());
    if (!usable) {
      this.credentials.delete(owner, domain);
      throw notConnected(domain);
    }
    const app = this.config(domain);
    let tokens: GitHubTokens;
    try {
      tokens = await this.tokenRequest(domain, {
        client_id: app.clientId,
        client_secret: app.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken!,
      });
    } catch (err) {
      if (err instanceof GitHubAuthorizationError) {
        // Revoked, or already used: the user has to connect again.
        this.credentials.delete(owner, domain);
        throw notConnected(domain);
      }
      throw err;
    }
    this.credentials.updateTokens(owner, domain, tokens);
    return tokens.accessToken;
  }

  private async tokenRequest(domain: string, body: Record<string, string>): Promise<GitHubTokens> {
    const res = await this.fetchFn(`https://${domain}/login/oauth/access_token`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'FlowState-TM' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new HttpError(502, 'github_error', `GitHub token endpoint answered ${res.status}`);
    const data = (await res.json()) as TokenResponse;
    // GitHub reports OAuth errors (bad code, bad refresh token) as 200 with `error`.
    if (data.error || !data.access_token) {
      throw new GitHubAuthorizationError(data.error_description ?? data.error ?? 'GitHub returned no token');
    }
    const at = this.now();
    return {
      accessToken: data.access_token,
      expiresAt: data.expires_in ? at + data.expires_in * 1000 : null,
      refreshToken: data.refresh_token ?? null,
      refreshExpiresAt: data.refresh_token_expires_in ? at + data.refresh_token_expires_in * 1000 : null,
    };
  }

  /** Forget the user's tokens, revoking the access token on GitHub first (best effort). */
  async disconnect(owner: string, domain: GitHubDomain): Promise<void> {
    const stored = this.credentials.getTokens(owner, domain);
    this.credentials.delete(owner, domain);
    if (!stored || !this.app || domain !== getDefaultDomain()) return;
    try {
      const basic = Buffer.from(`${this.app.clientId}:${this.app.clientSecret}`).toString('base64');
      await this.fetchFn(`${API_BASE_URLS[domain]}/applications/${encodeURIComponent(this.app.clientId)}/token`, {
        method: 'DELETE',
        headers: {
          Authorization: `Basic ${basic}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'FlowState-TM',
        },
        body: JSON.stringify({ access_token: stored.accessToken }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // The stored copy is gone either way; an unrevoked token still expires.
    }
  }
}
