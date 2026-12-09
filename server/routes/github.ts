import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GitHubMetadata, CommitFile } from '@shared/github/types';
import type { ConflictResponse, GitHubCommitResponse } from '@shared/api';
import type { CredentialStore, ModelStore } from '../store.ts';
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

const CredentialBody = z.object({
  token: z.string().trim().min(1).max(512),
  action: z.enum(['load', 'commit', 'create-issue', 'sync']).default('load'),
});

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
});

const COMMIT_BODY_LIMIT = 20 * 1024 * 1024;

export function registerGitHubRoutes(
  app: FastifyInstance,
  models: ModelStore,
  credentials: CredentialStore,
  fetchFn: FetchFn = fetch,
): void {
  const clientFor = (owner: string, domain: string): GitHubClient => {
    const token = credentials.getToken(owner, domain);
    if (!token) throw new HttpError(401, 'github_not_connected', `No GitHub token stored for ${domain}`, { domain });
    return new GitHubClient(token, domain, fetchFn);
  };

  // ── Credentials ───────────────────────────────────────────────────────────

  app.get('/api/github/credentials', async (req) => ({ credentials: credentials.list(req.userEmail) }));

  /** Validate the token against GitHub for the requested action, then store it encrypted. */
  app.put('/api/github/credentials/:domain', async (req, reply) => {
    const { domain } = parseBody(DomainParams, req.params);
    const { token, action } = parseBody(CredentialBody, req.body);
    const result = await new GitHubClient(token, domain, fetchFn).validateForAction(action);
    if (!result.valid || !result.user) {
      return reply.code(422).send({
        error: 'github_token_rejected',
        message: 'Token is missing required permissions',
        missingPermissions: result.missingPermissions,
        tokenType: result.tokenType,
      });
    }
    return credentials.put(req.userEmail, domain, result.user.login, token);
  });

  app.delete('/api/github/credentials/:domain', async (req, reply) => {
    const { domain } = parseBody(DomainParams, req.params);
    credentials.delete(req.userEmail, domain);
    return reply.code(204).send();
  });

  // ── Read-only browsing ────────────────────────────────────────────────────

  app.get('/api/github/:domain/repos', async (req) => {
    const { domain } = parseBody(DomainParams, req.params);
    const { page } = parseBody(PageQuery, req.query);
    const repos = await clientFor(req.userEmail, domain).listAccessibleRepositories(page);
    return { repos, hasNext: repos.length === 100 };
  });

  app.get('/api/github/:domain/repos/:owner/:repo', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    return clientFor(req.userEmail, domain).getRepository(owner, repo);
  });

  app.get('/api/github/:domain/repos/:owner/:repo/branches', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    return { branches: await clientFor(req.userEmail, domain).listBranches(owner, repo) };
  });

  app.get('/api/github/:domain/repos/:owner/:repo/threat-models', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { ref } = parseBody(RefQuery, req.query);
    return { files: await clientFor(req.userEmail, domain).listThreatModels(owner, repo, ref) };
  });

  app.get('/api/github/:domain/repos/:owner/:repo/file', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { path, ref } = parseBody(FileQuery, req.query);
    return clientFor(req.userEmail, domain).getFileContent(owner, repo, path, ref);
  });

  app.get('/api/github/:domain/repos/:owner/:repo/file-sha', async (req) => {
    const { domain, owner, repo } = parseBody(RepoParams, req.params);
    const { path, ref } = parseBody(FileQuery, req.query);
    return { sha: await clientFor(req.userEmail, domain).getFileSha(owner, repo, path, ref) };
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
    const client = clientFor(owner, body.domain);

    let fileSha: string;
    let commitSha: string;
    if (body.attachments.length === 0) {
      ({ fileSha, commitSha } = await client.putFile(body.owner, body.repo, body.path, body.content, body.message, body.branch, body.sha));
    } else {
      // The Git Data API has no per-file SHA guard, so check it ourselves first.
      const remote = await client.getFileSha(body.owner, body.repo, body.path, body.branch);
      if (remote !== (body.sha ?? null)) {
        throw new HttpError(409, 'github_conflict', `${body.path} changed on ${body.branch} since it was loaded`);
      }
      const files: CommitFile[] = [{ path: body.path, content: body.content }, ...body.attachments];
      ({ commitSha } = await client.commitFiles(body.owner, body.repo, body.branch, body.message, files));
      fileSha = (await client.getFileSha(body.owner, body.repo, body.path, body.branch)) ?? commitSha;
    }

    const github: GitHubMetadata = {
      domain: client.domain,
      owner: body.owner,
      repository: body.repo,
      branch: body.branch,
      path: body.path,
      sha: fileSha,
      loadedAt: Date.now(),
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
    return { model: modelInfo, commitSha, fileCount: 1 + body.attachments.length } satisfies GitHubCommitResponse;
  });

  app.post('/api/models/:id/github/sync', async (req) => {
    const { id } = parseBody(z.object({ id: ModelIdSchema }), req.params);
    const model = models.get(req.userEmail, id);
    if (!model) throw new HttpError(404, 'not_found');
    if (!model.github) throw new HttpError(400, 'not_linked', 'This model is not linked to a GitHub file');
    return syncWithGitHub(clientFor(req.userEmail, model.github.domain), model.github, validateModel(model.content));
  });
}
