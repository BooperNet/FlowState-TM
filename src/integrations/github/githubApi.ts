/**
 * Browser-side GitHub client. Every call goes to the FlowState API, which
 * holds the user's GitHub App token and talks to GitHub; the token never
 * reaches here.
 *
 * Method names and return shapes match what the modals expect, so they don't
 * care whether GitHub is reached directly or through the server.
 */
import type { GitHubDomain } from '@shared/github/domains';
import type { GitHubBranch, GitHubRepository } from '@shared/github/types';
import type { GitHubAppInfo, GitHubCredentialInfo, GitHubThreatModelFile } from '@shared/api';
import { api, ApiError } from '../../api/http';

export { ApiError as GitHubApiError };

/** True when the server has no usable token for the domain (not connected, or GitHub rejected it). */
export function isGitHubAuthError(err: unknown): boolean {
  return err instanceof ApiError && (err.code === 'github_not_connected' || err.code === 'github_unauthorized');
}

const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();
  return s ? `?${s}` : '';
};

export class GitHubApiClient {
  private readonly domain: GitHubDomain;

  constructor(domain: GitHubDomain) {
    this.domain = domain;
  }

  getDomain(): GitHubDomain {
    return this.domain;
  }

  private base(owner?: string, repo?: string): string {
    const d = `/github/${encodeURIComponent(this.domain)}`;
    return owner && repo ? `${d}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` : d;
  }

  /** First page (up to 100) of accessible repositories. */
  listAccessibleRepositories(): Promise<GitHubRepository[]> {
    return this.listAccessibleRepositoriesPage(1);
  }

  async listAccessibleRepositoriesPage(page = 1): Promise<GitHubRepository[]> {
    return (await api<{ repos: GitHubRepository[] }>('GET', `${this.base()}/repos${q({ page: String(page) })}`)).repos;
  }

  getRepository(owner: string, repo: string): Promise<GitHubRepository> {
    return api('GET', this.base(owner, repo));
  }

  async listBranches(owner: string, repo: string): Promise<GitHubBranch[]> {
    return (await api<{ branches: GitHubBranch[] }>('GET', `${this.base(owner, repo)}/branches`)).branches;
  }

  async listThreatModels(owner: string, repo: string, ref: string): Promise<GitHubThreatModelFile[]> {
    return (await api<{ files: GitHubThreatModelFile[] }>('GET', `${this.base(owner, repo)}/threat-models${q({ ref })}`)).files;
  }

  getFileContent(owner: string, repo: string, path: string, ref?: string): Promise<{ content: string; sha: string }> {
    return api('GET', `${this.base(owner, repo)}/file${q({ path, ref })}`);
  }

  async getFileSha(owner: string, repo: string, path: string, ref?: string): Promise<string | null> {
    return (await api<{ sha: string | null }>('GET', `${this.base(owner, repo)}/file-sha${q({ path, ref })}`)).sha;
  }
}

// ── Connection ───────────────────────────────────────────────────────────────

export async function listCredentials(): Promise<GitHubCredentialInfo[]> {
  return (await api<{ credentials: GitHubCredentialInfo[] }>('GET', '/github/credentials')).credentials;
}

/** Disconnect: the server revokes the token on GitHub and forgets it. */
export function deleteCredential(domain: GitHubDomain): Promise<void> {
  return api('DELETE', `/github/credentials/${encodeURIComponent(domain)}`);
}

let appInfo: Promise<GitHubAppInfo> | null = null;

/** Whether a GitHub App is configured, and its install link. Cached for the page's lifetime. */
export function getGitHubAppInfo(): Promise<GitHubAppInfo> {
  appInfo ??= api<GitHubAppInfo>('GET', '/github/app').catch((err: unknown) => {
    appInfo = null;
    throw err;
  });
  return appInfo;
}

/**
 * Open GitHub's authorization page in a new tab. The tab ends on
 * /github-connected.html, which reports back through onGitHubConnectEvent.
 */
export function openGitHubConnect(domain: GitHubDomain): void {
  window.open(`/api/github/connect/${encodeURIComponent(domain)}`, '_blank');
}

export type GitHubConnectStatus = 'connected' | 'installed' | 'denied' | 'expired' | 'failed';

/** Outcomes reported by the GitHub landing tab. Returns an unsubscribe function. */
export function onGitHubConnectEvent(handler: (status: GitHubConnectStatus) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel('flowstate-github');
  channel.onmessage = (e: MessageEvent<{ status?: GitHubConnectStatus }>) => {
    if (e.data?.status) handler(e.data.status);
  };
  return () => channel.close();
}
