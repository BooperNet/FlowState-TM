import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GitHubMetadata, CommitFile } from '@shared/github/types';
import type { ConflictResponse, GitHubCommitResponse } from '@shared/api';
import type { CredentialStore, ModelStore } from '../store.ts';
import { GitHubAuthorizationError, type GitHubAppAuth } from '../githubApp.ts';
import { DomainSchema, HttpError, ModelIdSchema, parseBody } from '../http.ts';
import { GitHubClient, type FetchFn } from '../github.ts';
import { syncWithGitHub } from '../githubSync.ts';
import { readName, validateModel } from '../yaml.ts';

const githubName = z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/);

const DomainParams = z.object({ domain: DomainSchema });
const RepoParams = DomainParams.extend({ owner: githubName, repo: githubName });
const PageQuery = z.object({ page: z.coerce.number().int().min(1).max(1000).default(1) });
const RefQuery = z.object({ ref: z.string().min(1).max(255) });
const FileQuery = z.object({ path: z.string().min(1).max(1024), ref: z.string().min(1).max(255).optional() });

const CallbackQuery = z.object({
  code: z.string().min(1).max(512).optional(),
  state: z.string().min(1).max(128).optional(),
  error: z.string().max(200).optional(),
});

/** Static page that tells other FlowState tabs the outcome, then closes itself. */
const DONE_PAGE = '/github-connected.html';

const CommitBody = z.object({
  domain: DomainSchema,
  owner: githubName,
  repo: githubName,
  branch: z.string().min(1).max(255),
  path: z.string().min(1).max(1024).regex(/\.ya?ml$/i, 'path must end in .yaml or .yml'),
  message: z.string().trim().min(1).max(5000),
  sha: z.string().max(100).optional(),
  content: z.string().min(1),
  baseVersion: z.number().int().positive(),
  attachments: z
    .array(z.object({ path: z.string().min(1).max(1024), content: z.string(), isBase64: z.boolean().optional() }))
    .max(5)
    .default([]),
  pullRequest: z
    .object({
      branch: z.string().trim().min(1).max(255),
      title: z.string().trim().min(1).max(256),
      body: z.string().max(65_536).default(''),
      draft: z.boolean().default(false),
    })
    .optional(),
});

const COMMIT_BODY_LIMIT = 20 * 1024 * 1024;

export function registerGitHubRoutes(
  app: FastifyInstance,
  models: ModelStore,
  credentials: CredentialStore,
  appAuth: GitHubAppAuth,
  fetchFn: FetchFn = fetch,
): void {
  const clientFor = async (owner: string, domain: string): Promise<GitHubClient> => {
    const token = await appAuth.accessToken(owner, domain);
    // A rejected token was revoked on GitHub: forget it so the UI asks to reconnect.
    return new GitHubClient(token, domain, fetchFn, () => credentials.delete(owner, domain));
  };

  // ── Connection (GitHub App user authorization) ────────────────────────────

  app.get('/api/github/app', async () => appAuth.info());

  app.get('/api/github/credentials', async (req) => ({ credentials: credentials.list(req.userEmail) }));

  /**
   * Opened as a top-level navigation (new tab): redirects to GitHub's consent
   * page. The state is bound to the signed-in user.
   */
  app.get('/api/github/connect/:domain', async (req, reply) => {
    const { domain } = parseBody(DomainParams, req.params);
    return reply.redirect(appAuth.authorizeUrl(req.userEmail, domain));
  });

  /** GitHub redirects here after consent. Always ends on DONE_PAGE with a status. */
  app.get('/api/github/callback', async (req, reply) => {
    const done = (status: string) => reply.redirect(`${DONE_PAGE}?status=${status}`);
    const query = CallbackQuery.safeParse(req.query);
    if (!query.success) return done('failed');
    const { code, state, error } = query.data;
    if (error === 'access_denied') return done('denied');
    if (error || !code || !state) return done('failed');
    try {
      await appAuth.completeAuthorization(req.userEmail, code, state);
      return done('connected');
    } catch (err) {
      if (err instanceof GitHubAuthorizationError) {
        req.log.warn({ reason: err.message }, 'github authorization failed');
        return done('expired');
      }
      req.log.error({ err }, 'github authorization failed');
      return done('failed');
    }
  });

  app.delete('/api/github/credentials/:domain', async (req, reply) => {
    const { domain } = parseBody(DomainParams, req.params);
    await appAuth.disconnect(req.userEmail, domain);
    return reply.code(204).send();
  });

  // ── Read-only browsing ────────────────────────────────────────────────────

  app.get('/api/github/:domain/repos', async (req) => {
    const { domain } = parseBody(DomainParams, req.params);
    const { page } = parseBody(PageQuery, req.query);
    const repos = await (await clientFor(req.userEmail, domain)).listAccessibleRepositories(page);
    return { repos, hasNext: repos.length === 100 };
  });

  app.get('/api/github/:domain/repos/:owner/:repo', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    return (await clientFor(req.userEmail, domain)).getRepository(owner, repo);
  });

  app.get('/api/github/:domain/repos/:owner/:repo/branches', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    return { branches: await (await clientFor(req.userEmail, domain)).listBranches(owner, repo) };
  });

  app.get('/api/github/:domain/repos/:owner/:repo/threat-models', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { ref } = parseBody(RefQuery, req.query);
    return { files: await (await clientFor(req.userEmail, domain)).listThreatModels(owner, repo, ref) };
  });

  app.get('/api/github/:domain/repos/:owner/:repo/file', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { path, ref } = parseBody(FileQuery, req.query);
    return (await clientFor(req.userEmail, domain)).getFileContent(owner, repo, path, ref);
  });

  app.get('/api/github/:domain/repos/:owner/:repo/file-sha', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { path, ref } = parseBody(FileQuery, req.query);
    return { sha: await (await clientFor(req.userEmail, domain)).getFileSha(owner, repo, path, ref) };
  });

  // ── Model-bound operations ────────────────────────────────────────────────

  /**
   * Commit the model (plus optional diagram/markdown attachments) and record
   * the new GitHub link on the model in the same request.
   */
  app.post('/api/models/:id/github/commit', { bodyLimit: COMMIT_BODY_LIMIT }, async (req, reply) => {
    const { id } = parseBody(z.object({ id: ModelIdSchema }), req.params);
    const body = parseBody(CommitBody, req.body);
    const owner = req.userEmail;

    const model = models.get(owner, id);
    if (!model) throw new HttpError(404, 'not_found');
    if (model.version !== body.baseVersion) {
      return reply.code(409).send({ error: 'conflict', current: model } satisfies ConflictResponse);
    }
    const name = readName(body.content) ?? 'Untitled';
    const client = await clientFor(owner, body.domain);

    const pr = body.pullRequest;
    if (pr && pr.branch === body.branch) throw new HttpError(400, 'bad_request', 'The new branch must differ from the base branch');
    // Commits go to the new branch when opening a pull request.
    const branch = pr ? pr.branch : body.branch;

    // The Git Data API has no per-file SHA guard, and a new branch shouldn't be
    // left behind by a commit that was always going to fail, so check first.
    if (pr || body.attachments.length > 0) {
      const remote = await client.getFileSha(body.owner, body.repo, body.path, body.branch);
      if (remote !== (body.sha ?? null)) {
        throw new HttpError(409, 'github_conflict', `${body.path} changed on ${body.branch} since it was loaded`);
      }
    }
    if (pr) await client.createBranch(body.owner, body.repo, body.branch, pr.branch);

    let fileSha: string;
    let commitSha: string;
    try {
      if (body.attachments.length === 0) {
        ({ fileSha, commitSha } = await client.putFile(body.owner, body.repo, body.path, body.content, body.message, branch, body.sha));
      } else {
        const files: CommitFile[] = [{ path: body.path, content: body.content }, ...body.attachments];
        ({ commitSha } = await client.commitFiles(body.owner, body.repo, branch, body.message, files));
        fileSha = (await client.getFileSha(body.owner, body.repo, body.path, branch)) ?? commitSha;
      }
    } catch (err) {
      if (pr) await client.deleteBranch(body.owner, body.repo, pr.branch).catch(() => {});
      throw err;
    }

    // The commit landed. A pull request that fails to open doesn't undo it:
    // the model links to the new branch either way.
    let pullRequest: GitHubCommitResponse['pullRequest'];
    let pullRequestError: string | undefined;
    if (pr) {
      try {
        pullRequest = await client.createPullRequest(body.owner, body.repo, {
          head: pr.branch,
          base: body.branch,
          title: pr.title,
          body: pr.body,
          draft: pr.draft,
        });
      } catch (err) {
        req.log.warn({ err }, 'opening pull request failed');
        pullRequestError = err instanceof Error ? err.message : 'Could not open the pull request';
      }
    }

    const prev = model.github;
    const sameBranch =
      prev && prev.domain === client.domain && prev.owner === body.owner && prev.repository === body.repo && prev.branch === branch;
    const prNumber = pullRequest?.number ?? (sameBranch ? prev.pullRequest : undefined);
    const github: GitHubMetadata = {
      domain: client.domain,
      owner: body.owner,
      repository: body.repo,
      branch,
      path: body.path,
      sha: fileSha,
      loadedAt: Date.now(),
      ...(prNumber ? { pullRequest: prNumber } : {}),
    };
    const saved = models.update(owner, id, { name, content: body.content, baseVersion: body.baseVersion, github });
    let modelInfo: GitHubCommitResponse['model'];
    if (saved.ok) {
      modelInfo = { version: saved.version, updatedAt: saved.updatedAt, name: saved.name, github };
    } else {
      // Another tab saved while we were committing. Record the link but keep
      // the client's base version, so its next save surfaces the conflict.
      models.setGithub(owner, id, github);
      modelInfo = { version: body.baseVersion, updatedAt: model.updatedAt, name: model.name, github };
    }
    return {
      model: modelInfo,
      commitSha,
      fileCount: 1 + body.attachments.length,
      ...(pullRequest ? { pullRequest } : {}),
      ...(pullRequestError ? { pullRequestError } : {}),
    } satisfies GitHubCommitResponse;
  });

  app.post('/api/models/:id/github/sync', async (req) => {
    const { id } = parseBody(z.object({ id: ModelIdSchema }), req.params);
    const model = models.get(req.userEmail, id);
    if (!model) throw new HttpError(404, 'not_found');
    if (!model.github) throw new HttpError(400, 'not_linked', 'This model is not linked to a GitHub file');
    return syncWithGitHub(await clientFor(req.userEmail, model.github.domain), model.github, validateModel(model.content));
  });
}
