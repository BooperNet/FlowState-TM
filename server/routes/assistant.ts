import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AssistantEvent, AssistantStateResponse } from '@shared/assistant/types';
import { getDefaultDomain } from '@shared/github/domains';
import type { CredentialStore, ModelStore } from '../store.ts';
import type { GitHubAppAuth } from '../githubApp.ts';
import { GitHubClient, type FetchFn } from '../github.ts';
import { HttpError, ModelIdSchema, parseBody } from '../http.ts';
import { validateModel } from '../yaml.ts';
import { ConversationStore, toWire } from '../assistant/conversations.ts';
import { runTurn, type AssistantSettings, type MessagesClient } from '../assistant/agent.ts';
import type { Db } from '../db.ts';

export interface AssistantDeps {
  db: Db;
  models: ModelStore;
  credentials: CredentialStore;
  appAuth: GitHubAppAuth;
  fetchFn: FetchFn;
  /** Null when no API key is configured. */
  assistant: { client: MessagesClient; settings: AssistantSettings } | null;
  /** Response headers the app's onSend hook would add; a hijacked stream skips that hook. */
  securityHeaders: Record<string, string>;
}

const conversationId = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const IdParams = z.object({ id: ModelIdSchema });
const ConversationParams = IdParams.extend({ cid: conversationId });

const TurnBody = z
  .object({
    conversationId: conversationId.optional(),
    content: z.string().min(1),
    message: z.string().trim().min(1).max(10_000).optional(),
    access: z.object({ allow: z.boolean() }).optional(),
  })
  .refine((b) => (b.message === undefined) !== (b.access === undefined), 'send either message or access');

/** Ping often enough that the Tunnel and browsers keep an idle stream open. */
const KEEPALIVE_MS = 15_000;

export function registerAssistantRoutes(app: FastifyInstance, deps: AssistantDeps): void {
  const conversations = new ConversationStore(deps.db);
  /** Conversations with a turn in progress: one at a time each. */
  const busy = new Set<string>();

  const loadModel = (owner: string, params: unknown) => {
    const { id } = parseBody(IdParams, params);
    const model = deps.models.get(owner, id);
    if (!model) throw new HttpError(404, 'not_found');
    return model;
  };

  app.get('/api/models/:id/assistant', async (req): Promise<AssistantStateResponse> => {
    const model = loadModel(req.userEmail, req.params);
    const latest = conversations.latest(req.userEmail, model.id);
    return { configured: deps.assistant !== null, conversation: latest ? toWire(latest) : null };
  });

  app.delete('/api/models/:id/assistant/:cid', async (req, reply) => {
    const { id, cid } = parseBody(ConversationParams, req.params);
    if (busy.has(cid)) throw new HttpError(409, 'busy', 'The assistant is still answering');
    if (!conversations.delete(req.userEmail, id, cid)) throw new HttpError(404, 'not_found');
    return reply.code(204).send();
  });

  app.post(
    '/api/models/:id/assistant/turn',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const assistant = deps.assistant;
      if (!assistant) throw new HttpError(503, 'assistant_not_configured', 'The assistant has no Claude API key configured');
      const owner = req.userEmail;
      const model = loadModel(owner, req.params);
      const body = parseBody(TurnBody, req.body);
      const current = validateModel(body.content);

      const conversation = body.conversationId
        ? conversations.get(owner, model.id, body.conversationId)
        : conversations.create(owner, model.id);
      if (!conversation) throw new HttpError(404, 'not_found', 'Conversation not found');
      if (busy.has(conversation.id)) throw new HttpError(409, 'busy', 'The assistant is still answering');
      if (body.access && !conversation.pending) throw new HttpError(409, 'no_pending_access', 'Nothing is waiting for an access decision');
      if (body.message && conversation.pending) throw new HttpError(409, 'access_pending', 'Allow or deny the pending repository request first');

      busy.add(conversation.id);
      const stream = openStream(reply, deps.securityHeaders);
      const abort = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) abort.abort();
      });
      stream.send({ type: 'conversation', id: conversation.id });

      const domain = model.github?.domain ?? getDefaultDomain();
      const github = async () => {
        const token = await deps.appAuth.accessToken(owner, domain);
        return new GitHubClient(token, domain, deps.fetchFn, () => deps.credentials.delete(owner, domain));
      };

      try {
        await runTurn({
          conversation,
          model: current,
          message: body.message,
          access: body.access,
          client: assistant.client,
          settings: assistant.settings,
          github,
          emit: stream.send,
          signal: abort.signal,
          log: req.log,
        });
      } catch (err) {
        if (!abort.signal.aborted) {
          req.log.error({ err }, 'assistant turn failed');
          const message = err instanceof HttpError ? err.message : 'The assistant could not answer. Try again.';
          conversation.items.push({ kind: 'error', message });
          stream.send({ type: 'error', message });
        }
      } finally {
        conversations.save(conversation);
        busy.delete(conversation.id);
        stream.send({ type: 'done' });
        stream.end();
      }
      return reply;
    },
  );
}

function openStream(reply: FastifyReply, headers: Record<string, string>) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    ...headers,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  const ping = setInterval(() => res.write(': ping\n\n'), KEEPALIVE_MS);
  return {
    send: (event: AssistantEvent) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    end: () => {
      clearInterval(ping);
      if (!res.writableEnded) res.end();
    },
  };
}
