/**
 * Server-side GitHub REST client. The browser never sees the token: it calls
 * FlowState's API, which calls GitHub with the user's GitHub App user access
 * token. That token only reaches repositories where the App is installed.
 *
 * Every owner/repo/path/ref that reaches a URL is validated first, so a request
 * can only ever address `/repos/{owner}/{repo}/...` on the configured domain.
 */
import type { GitHubDomain } from '@shared/github/domains';
import { API_BASE_URLS, isValidDomain, pullRequestUrl } from '@shared/github/domains';
import type {
  CommitFile,
  GitHubBranch,
  GitHubContent,
  GitHubIssue,
  GitHubRepository,
  GitHubUser,
} from '@shared/github/types';
import type { GitHubThreatModelFile } from '@shared/api';

export class GitHubApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

export class GitHubInputError extends Error {}

// ── Input validation ─────────────────────────────────────────────────────────

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

export function assertDomain(domain: string): asserts domain is GitHubDomain {
  if (!isValidDomain(domain)) throw new GitHubInputError(`unknown GitHub domain: ${domain}`);
}

/** GitHub owner or repository name. */
export function assertName(value: string, what: string): void {
  if (!NAME_RE.test(value) || value === '.' || value === '..') throw new GitHubInputError(`invalid ${what}`);
}

/** Repository-relative file path: no leading slash, no `.`/`..` segments. */
export function assertPath(path: string): void {
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (!path || path.length > 1024 || /[\0-\x1f]/.test(path)) throw new GitHubInputError('invalid path');
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new GitHubInputError('invalid path');
}

/** Branch name or commit-ish (git check-ref-format, loosely). */
export function assertRef(ref: string): void {
  if (!ref || ref.length > 255 || /[\0-\x20~^:?*[\\\x7f]/.test(ref) || ref.includes('..') || ref.startsWith('/') || ref.endsWith('/')) {
    throw new GitHubInputError('invalid ref');
  }
}

/** Per installation: 1000 repositories is plenty for a picker. */
const MAX_REPO_PAGES = 10;

const enc = encodeURIComponent;
const encPath = (path: string) => path.split('/').map(enc).join('/');

// ── Client ───────────────────────────────────────────────────────────────────

export type FetchFn = typeof fetch;

interface RequestOptions {
  method?: string;
  body?: unknown;
}

export class GitHubClient {
  readonly domain: GitHubDomain;
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly onUnauthorized: () => void;

  /** `onUnauthorized` runs when GitHub rejects the token (revoked or expired). */
  constructor(token: string, domain: string, fetchFn: FetchFn = fetch, onUnauthorized: () => void = () => {}) {
    assertDomain(domain);
    this.domain = domain;
    this.token = token;
    this.baseUrl = API_BASE_URLS[domain];
    this.fetchFn = fetchFn;
    this.onUnauthorized = onUnauthorized;
  }

  private async raw(endpoint: string, opts: RequestOptions = {}): Promise<Response> {
    const res = await this.fetchFn(`${this.baseUrl}${endpoint}`, {
      method: opts.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'FlowState-TM',
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      let message = `GitHub API error: ${res.status}`;
      try {
        const body = (await res.json()) as { message?: unknown };
        if (typeof body.message === 'string') message = body.message;
      } catch {
        // not JSON
      }
      if (res.status === 401) this.onUnauthorized();
      throw new GitHubApiError(message, res.status);
    }
    return res;
  }

  private async request<T>(endpoint: string, opts?: RequestOptions): Promise<T> {
    const res = await this.raw(endpoint, opts);
    return (res.status === 204 ? {} : await res.json()) as T;
  }

  private repoPath(owner: string, repo: string): string {
    assertName(owner, 'owner');
    assertName(repo, 'repository');
    return `/repos/${enc(owner)}/${enc(repo)}`;
  }

  getUser(): Promise<GitHubUser> {
    return this.request<GitHubUser>('/user');
  }

  /**
   * One page (100) of repositories reachable with this token: those the user
   * can access in every installation of the App, most recently updated first.
   * GitHub has no single sorted listing for this, so all are collected first.
   */
  async listAccessibleRepositories(page = 1): Promise<GitHubRepository[]> {
    const p = Math.max(1, Math.min(1000, Math.trunc(page) || 1));
    const { installations } = await this.request<{ installations: Array<{ id: number }> }>('/user/installations?per_page=100');
    const byId = new Map<number, GitHubRepository>();
    for (const { id } of installations) {
      if (!Number.isSafeInteger(id)) continue;
      for (let n = 1; n <= MAX_REPO_PAGES; n++) {
        const { repositories } = await this.request<{ repositories: GitHubRepository[] }>(
          `/user/installations/${id}/repositories?per_page=100&page=${n}`,
        );
        repositories.forEach((r) => byId.set(r.id, r));
        if (repositories.length < 100) break;
      }
    }
    const all = [...byId.values()].sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
    return all.slice((p - 1) * 100, p * 100);
  }

  getRepository(owner: string, repo: string): Promise<GitHubRepository> {
    return this.request<GitHubRepository>(this.repoPath(owner, repo));
  }

  listBranches(owner: string, repo: string): Promise<GitHubBranch[]> {
    return this.request<GitHubBranch[]>(`${this.repoPath(owner, repo)}/branches?per_page=100`);
  }

  private async getContents(owner: string, repo: string, path: string, ref?: string): Promise<GitHubContent | GitHubContent[]> {
    assertPath(path);
    if (ref !== undefined) assertRef(ref);
    const query = ref ? `?ref=${enc(ref)}` : '';
    return this.request(`${this.repoPath(owner, repo)}/contents/${encPath(path)}${query}`);
  }

  async getFileContent(owner: string, repo: string, path: string, ref?: string): Promise<{ content: string; sha: string }> {
    const result = await this.getContents(owner, repo, path, ref);
    if (Array.isArray(result)) throw new GitHubApiError('Path is a directory, not a file', 400);
    if (result.type !== 'file' || result.content === undefined) throw new GitHubApiError('Path is not a file or has no content', 400);
    return { content: Buffer.from(result.content, 'base64').toString('utf8'), sha: result.sha };
  }

  /** Blob SHA of a file, or null when it does not exist. */
  async getFileSha(owner: string, repo: string, path: string, ref?: string): Promise<string | null> {
    try {
      const contents = await this.getContents(owner, repo, path, ref);
      return Array.isArray(contents) ? null : contents.sha;
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * YAML files under `.threat-models/`, found with one recursive tree request
   * instead of one contents request per directory.
   */
  async listThreatModels(owner: string, repo: string, ref: string): Promise<GitHubThreatModelFile[]> {
    assertRef(ref);
    let tree: { tree: Array<{ path: string; type: string; sha: string; size?: number }>; truncated: boolean };
    try {
      tree = await this.request(`${this.repoPath(owner, repo)}/git/trees/${enc(ref)}?recursive=1`);
    } catch (err) {
      if (err instanceof GitHubApiError && (err.status === 404 || err.status === 409)) return []; // missing ref or empty repo
      throw err;
    }
    return tree.tree
      .filter((e) => e.type === 'blob' && e.path.startsWith('.threat-models/') && /\.ya?ml$/i.test(e.path))
      .map((e) => ({ name: e.path.slice(e.path.lastIndexOf('/') + 1), path: e.path, sha: e.sha, size: e.size ?? 0 }));
  }

  /** Every file and directory at `ref`, from one recursive tree request. */
  async listTree(
    owner: string,
    repo: string,
    ref: string,
  ): Promise<{ entries: Array<{ path: string; type: 'blob' | 'tree'; size?: number }>; truncated: boolean }> {
    assertRef(ref);
    const tree = await this.request<{ tree: Array<{ path: string; type: string; size?: number }>; truncated: boolean }>(
      `${this.repoPath(owner, repo)}/git/trees/${enc(ref)}?recursive=1`,
    );
    return {
      entries: tree.tree
        .filter((e) => e.type === 'blob' || e.type === 'tree')
        .map((e) => ({ path: e.path, type: e.type as 'blob' | 'tree', size: e.size })),
      truncated: tree.truncated,
    };
  }

  async getLatestCommitDate(owner: string, repo: string, path: string, branch: string): Promise<string | null> {
    assertPath(path);
    assertRef(branch);
    const params = new URLSearchParams({ path, sha: branch, per_page: '1' });
    const commits = await this.request<Array<{ commit: { author?: { date?: string } } }>>(
      `${this.repoPath(owner, repo)}/commits?${params}`,
    );
    return commits[0]?.commit.author?.date ?? null;
  }

  getIssue(owner: string, repo: string, issueNumber: number): Promise<GitHubIssue> {
    if (!Number.isSafeInteger(issueNumber) || issueNumber < 1) throw new GitHubInputError('invalid issue number');
    return this.request<GitHubIssue>(`${this.repoPath(owner, repo)}/issues/${issueNumber}`);
  }

  /** Create or update one file with the Contents API. `sha` guards against overwriting a newer version. */
  async putFile(owner: string, repo: string, path: string, content: string, message: string, branch: string, sha?: string) {
    assertPath(path);
    assertRef(branch);
    const res = await this.request<{ content: { sha: string }; commit: { sha: string } }>(
      `${this.repoPath(owner, repo)}/contents/${encPath(path)}`,
      {
        method: 'PUT',
        body: { message, branch, content: Buffer.from(content, 'utf8').toString('base64'), ...(sha ? { sha } : {}) },
      },
    );
    return { fileSha: res.content.sha, commitSha: res.commit.sha };
  }

  /** Create `name` at the current head of `from`. Answers 409 if `name` already exists. */
  async createBranch(owner: string, repo: string, from: string, name: string): Promise<void> {
    assertRef(from);
    assertRef(name);
    const base = this.repoPath(owner, repo);
    const head = await this.request<{ object: { sha: string } }>(`${base}/git/ref/heads/${encPath(from)}`);
    try {
      await this.request(`${base}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${name}`, sha: head.object.sha } });
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 422) throw new GitHubApiError(`Branch ${name} already exists`, 409);
      throw err;
    }
  }

  async deleteBranch(owner: string, repo: string, name: string): Promise<void> {
    assertRef(name);
    await this.request(`${this.repoPath(owner, repo)}/git/refs/heads/${encPath(name)}`, { method: 'DELETE' });
  }

  async createPullRequest(
    owner: string,
    repo: string,
    pr: { head: string; base: string; title: string; body: string; draft: boolean },
  ): Promise<{ number: number; url: string }> {
    assertRef(pr.head);
    assertRef(pr.base);
    const res = await this.request<{ number: number }>(`${this.repoPath(owner, repo)}/pulls`, {
      method: 'POST',
      body: { title: pr.title, head: pr.head, base: pr.base, body: pr.body, draft: pr.draft },
    });
    if (!Number.isSafeInteger(res.number) || res.number < 1) throw new GitHubApiError('GitHub returned no pull request number', 502);
    // Built from validated parts rather than echoing GitHub's html_url.
    return { number: res.number, url: pullRequestUrl(this.domain, owner, repo, res.number) };
  }

  /** Atomic multi-file commit through the Git Data API. */
  async commitFiles(owner: string, repo: string, branch: string, message: string, files: CommitFile[]): Promise<{ commitSha: string }> {
    assertRef(branch);
    files.forEach((f) => assertPath(f.path));
    const base = this.repoPath(owner, repo);
    const ref = await this.request<{ object: { sha: string } }>(`${base}/git/ref/heads/${encPath(branch)}`);
    const parent = await this.request<{ tree: { sha: string } }>(`${base}/git/commits/${ref.object.sha}`);

    const tree = await Promise.all(
      files.map(async (f) => {
        if (!f.isBase64) return { path: f.path, mode: '100644', type: 'blob', content: f.content };
        const blob = await this.request<{ sha: string }>(`${base}/git/blobs`, {
          method: 'POST',
          body: { content: f.content, encoding: 'base64' },
        });
        return { path: f.path, mode: '100644', type: 'blob', sha: blob.sha };
      }),
    );
    const newTree = await this.request<{ sha: string }>(`${base}/git/trees`, {
      method: 'POST',
      body: { tree, base_tree: parent.tree.sha },
    });
    const commit = await this.request<{ sha: string }>(`${base}/git/commits`, {
      method: 'POST',
      body: { message, tree: newTree.sha, parents: [ref.object.sha] },
    });
    // Not forced: if the branch moved since we read it, GitHub rejects this.
    await this.request(`${base}/git/refs/heads/${encPath(branch)}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    return { commitSha: commit.sha };
  }

}

/** Run fn over items with at most `limit` in flight. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}
