import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GitHubMetadata } from '@shared/github/types';
import type { ConflictResponse, ModelDetail, ShareResponse, UpdateModelResponse } from '@shared/api';
import type { ModelStore, ShareStore } from '../store.ts';
import { GitHubMetadataSchema, HttpError, ModelIdSchema, parseBody } from '../http.ts';
import { canonicalModelYaml, readName, renameModelYaml, validateModel } from '../yaml.ts';

const CreateBody = z.object({
  content: z.string().min(1),
  github: GitHubMetadataSchema.nullable().optional(),
});

const UpdateBody = z.object({
  content: z.string().min(1),
  baseVersion: z.number().int().positive(),
  github: GitHubMetadataSchema.nullable().optional(),
});

const RenameBody = z.object({ name: z.string().trim().min(1).max(200) });
const DuplicateBody = z.object({ name: z.string().trim().min(1).max(200).optional() }).optional();
const IdParams = z.object({ id: ModelIdSchema });
const TokenParams = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/) });

export function registerModelRoutes(app: FastifyInstance, models: ModelStore, shares: ShareStore): void {
  const load = (owner: string, params: unknown): ModelDetail => {
    const { id } = parseBody(IdParams, params);
    const model = models.get(owner, id);
    if (!model) throw new HttpError(404, 'not_found');
    return model;
  };

  const createFrom = (owner: string, raw: string, github: GitHubMetadata | null = null): ModelDetail => {
    const parsed = validateModel(raw);
    const content = canonicalModelYaml(parsed);
    return models.create(owner, { name: parsed.name?.trim() || 'Untitled', content, github });
  };

  app.get('/api/models', async (req) => ({ models: models.list(req.userEmail) }));

  app.post('/api/models', async (req, reply) => {
    const body = parseBody(CreateBody, req.body);
    return reply.code(201).send(createFrom(req.userEmail, body.content, (body.github as GitHubMetadata | undefined) ?? null));
  });

  app.get('/api/models/:id', async (req) => load(req.userEmail, req.params));

  app.put('/api/models/:id', async (req, reply) => {
    const { id } = parseBody(IdParams, req.params);
    const body = parseBody(UpdateBody, req.body);
    const existingName = readName(body.content);
    const result = models.update(req.userEmail, id, {
      name: existingName ?? 'Untitled',
      content: body.content,
      baseVersion: body.baseVersion,
      github: body.github as GitHubMetadata | null | undefined,
    });
    if (!result.ok && result.reason === 'not_found') throw new HttpError(404, 'not_found');
    if (!result.ok) return reply.code(409).send({ error: 'conflict', current: result.current } satisfies ConflictResponse);
    return { version: result.version, updatedAt: result.updatedAt, name: result.name } satisfies UpdateModelResponse;
  });

  /** Rename = rewrite the YAML `name:` field, so the file and the list agree. */
  app.patch('/api/models/:id', async (req, reply) => {
    const model = load(req.userEmail, req.params);
    const { name } = parseBody(RenameBody, req.body);
    const result = models.update(req.userEmail, model.id, {
      name,
      content: renameModelYaml(model.content, name),
      baseVersion: model.version,
    });
    if (!result.ok) return reply.code(409).send({ error: 'conflict' });
    return { version: result.version, updatedAt: result.updatedAt, name: result.name } satisfies UpdateModelResponse;
  });

  app.delete('/api/models/:id', async (req, reply) => {
    const { id } = parseBody(IdParams, req.params);
    if (!models.delete(req.userEmail, id)) throw new HttpError(404, 'not_found');
    return reply.code(204).send();
  });

  app.post('/api/models/:id/duplicate', async (req, reply) => {
    const model = load(req.userEmail, req.params);
    const body = parseBody(DuplicateBody, req.body ?? undefined);
    const name = body?.name ?? `${model.name} (copy)`;
    const copy = models.create(req.userEmail, {
      name,
      content: renameModelYaml(model.content, name),
      github: model.github,
    });
    return reply.code(201).send(copy);
  });

  app.post('/api/models/:id/shares', async (req, reply) => {
    const model = load(req.userEmail, req.params);
    return reply.code(201).send({ token: shares.create(req.userEmail, model) } satisfies ShareResponse);
  });

  /** Opening a share link gives the visitor their own copy of the snapshot. */
  app.post('/api/shares/:token/copy', async (req, reply) => {
    const { token } = parseBody(TokenParams, req.params);
    const snapshot = shares.get(token);
    if (!snapshot) throw new HttpError(404, 'not_found');
    return reply.code(201).send(createFrom(req.userEmail, snapshot.content, snapshot.github));
  });
}
