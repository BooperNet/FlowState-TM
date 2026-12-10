import { describe, it, expect } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import type { AssistantEvent } from '@shared/assistant/types';
import type { ModelDetail } from '@shared/api';
import { parseYaml } from '../../src/utils/yaml/yamlParser';
import type { MessagesClient } from '../assistant/agent.ts';
import { makeApp, MODEL_YAML, stubFetch, TEST_GITHUB_APP } from './helpers.ts';

const ALICE = 'alice@example.com';

type Block = Anthropic.Beta.BetaContentBlock;
type Params = Anthropic.Beta.MessageCreateParamsNonStreaming;

const text = (t: string): Block => ({ type: 'text', text: t, citations: null }) as Block;
const thinking = (sig: string): Block => ({ type: 'thinking', thinking: '', signature: sig }) as Block;
let toolSeq = 0;
const tool = (name: string, input: unknown): Block => ({ type: 'tool_use', id: `toolu_${++toolSeq}`, name, input }) as Block;

function reply(content: Block[], stop: Anthropic.Beta.BetaStopReason = content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn') {
  return { id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop } as unknown as Anthropic.Beta.BetaMessage;
}

/** Claude stand-in: returns the scripted replies in order and records each request. */
function scripted(...replies: Anthropic.Beta.BetaMessage[]) {
  const requests: Params[] = [];
  const client: MessagesClient = {
    create: async (params) => {
      requests.push(structuredClone(params));
      const next = replies.shift();
      if (!next) throw new Error('no scripted reply left');
      return next;
    },
  };
  return { client, requests };
}

function events(body: string): AssistantEvent[] {
  return body
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => JSON.parse(chunk.slice(6)) as AssistantEvent);
}

async function setup(client: MessagesClient, fetchFn?: Parameters<typeof makeApp>[0]) {
  const t = await makeApp(fetchFn, undefined, TEST_GITHUB_APP, client);
  const created = await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } });
  const model = created.json() as ModelDetail;
  const turn = async (payload: object, who = ALICE) => {
    const res = await t.as(who, { method: 'POST', url: `/api/models/${model.id}/assistant/turn`, payload: { content: MODEL_YAML, ...payload } });
    return { res, events: res.statusCode === 200 ? events(res.body) : [] };
  };
  return { ...t, model, turn };
}

describe('assistant', () => {
  it('reports when no API key is configured', async () => {
    const t = await makeApp();
    const model = (await t.as(ALICE, { method: 'POST', url: '/api/models', payload: { content: MODEL_YAML } })).json() as ModelDetail;
    const state = await t.as(ALICE, { url: `/api/models/${model.id}/assistant` });
    expect(state.json()).toEqual({ configured: false, conversation: null });
    const res = await t.as(ALICE, { method: 'POST', url: `/api/models/${model.id}/assistant/turn`, payload: { content: MODEL_YAML, message: 'hi' } });
    expect(res.statusCode).toBe(503);
  });

  it('runs tools on a copy of the model and streams a proposal', async () => {
    const claude = scripted(
      reply([thinking('sig-1'), text('Adding a threat.'), tool('upsert_threat', { name: 'Session hijacking', affected_components: ['web'] })]),
      reply([tool('upsert_data_flow', { source: 'web', destination: 'nowhere' })]),
      reply([text('Done: one new threat.')]),
    );
    const t = await setup(claude.client);
    const { res, events: ev } = await t.turn({ message: 'Find threats for the web app' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(ev.map((e) => e.type)).toEqual(['conversation', 'text', 'text', 'proposal', 'done']);

    const proposal = ev.find((e) => e.type === 'proposal')!;
    if (proposal.type !== 'proposal') throw new Error();
    expect(proposal.changeCount).toBe(1);
    expect(parseYaml(proposal.content).threats).toEqual([
      expect.objectContaining({ ref: 'session-hijacking', name: 'Session hijacking', affected_components: ['web'] }),
    ]);

    // The model went in the first user message; the assistant content was replayed unchanged.
    const [first, second, third] = claude.requests;
    expect(first.messages[0].content).toContain('<current_model format="yaml">');
    expect(first.messages[0].content).toContain('Find threats for the web app');
    expect(first.model).toBe('claude-opus-5-5');
    expect(second.messages[1]).toEqual({ role: 'assistant', content: claude.requests[1].messages[1].content });
    expect((second.messages[1].content as Block[])[0]).toEqual(thinking('sig-1'));
    // The bad data flow came back as an error result.
    const badResult = (third.messages[4].content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(badResult).toMatchObject({ is_error: true, content: expect.stringContaining('Unknown refs') });

    // The stored model is untouched: the editor applies the proposal.
    const stored = (await t.as(ALICE, { url: `/api/models/${t.model.id}` })).json() as ModelDetail;
    expect(stored.content).toBe(t.model.content);

    const state = (await t.as(ALICE, { url: `/api/models/${t.model.id}/assistant` })).json();
    expect(state.conversation.items.map((i: { kind: string }) => i.kind)).toEqual(['user', 'assistant', 'assistant', 'proposal']);
    expect((await t.as('bob@example.com', { url: `/api/models/${t.model.id}/assistant` })).statusCode).toBe(404);
  });

  it("doesn't resend an unchanged model, and resends it after the user changed it", async () => {
    const claude = scripted(reply([text('a')]), reply([text('b')]), reply([text('c')]));
    const t = await setup(claude.client);
    const id = (await t.turn({ message: 'one' })).events[0];
    if (id.type !== 'conversation') throw new Error();
    await t.turn({ conversationId: id.id, message: 'two' });
    expect(claude.requests[1].messages[2]).toEqual({ role: 'user', content: 'two' });
    await t.turn({ conversationId: id.id, message: 'three', content: MODEL_YAML.replace('Test Model', 'Renamed') });
    expect(claude.requests[2].messages[4].content).toContain('name: Renamed');
  });

  it('pauses for repository access and resumes with the decision', async () => {
    const stub = stubFetch([
      ['POST /login/oauth/access_token', () => ({ body: { access_token: 'ghu_x', expires_in: 28800, refresh_token: 'ghr_x', refresh_token_expires_in: 1e7 } })],
      ['GET /user', () => ({ body: { login: 'alice-gh', id: 1, avatar_url: '', name: null } })],
      ['GET /repos/acme/api', () => ({ body: { id: 1, name: 'api', full_name: 'acme/api', default_branch: 'main', private: true, owner: { login: 'acme', type: 'Organization' }, description: null } })],
      ['GET /repos/acme/api/contents/src/server.ts', () => ({ body: { type: 'file', sha: 's', content: Buffer.from('app.listen()').toString('base64') } })],
    ]);
    const claude = scripted(
      reply([
        tool('read_repo_file', { repository: 'acme/api', path: 'src/server.ts' }),
        tool('request_repo_access', { repository: 'acme/api', reason: 'See how the API authenticates' }),
      ]),
      reply([tool('read_repo_file', { repository: 'acme/api', path: 'src/server.ts' })]),
      reply([text('It uses app.listen.')]),
    );
    const t = await setup(claude.client, stub.fn);

    // Connect GitHub for Alice.
    const start = await t.as(ALICE, { url: '/api/github/connect/github.com' });
    const state = new URL(String(start.headers.location)).searchParams.get('state')!;
    await t.as(ALICE, { url: `/api/github/callback?code=c&state=${encodeURIComponent(state)}` });

    const first = await t.turn({ message: 'Look at the API code' });
    expect(first.events.map((e) => e.type)).toEqual(['conversation', 'access_request', 'done']);
    const cid = (first.events[0] as { id: string }).id;
    expect(stub.calls.some((c) => c.url.startsWith('/repos/acme/api'))).toBe(false); // nothing read before the grant

    expect((await t.turn({ conversationId: cid, message: 'hello?' })).res.statusCode).toBe(409);
    const stateRes = (await t.as(ALICE, { url: `/api/models/${t.model.id}/assistant` })).json();
    expect(stateRes.conversation.pendingAccess).toEqual({ repository: 'acme/api', reason: 'See how the API authenticates' });

    const second = await t.turn({ conversationId: cid, access: { allow: true } });
    expect(second.events.map((e) => e.type)).toEqual(['conversation', 'activity', 'text', 'done']);

    // Both tool calls of the paused message were answered in one user message.
    const resumed = claude.requests[1].messages[2].content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(resumed.map((r) => [r.is_error ?? false, String(r.content).slice(0, 30)])).toEqual([
      [true, 'No access to acme/api. Call re'],
      [false, 'The user allowed read access t'],
    ]);
    const read = claude.requests[2].messages[4].content as Anthropic.Beta.BetaToolResultBlockParam[];
    expect(read[0].content).toBe('app.listen()');
    // Only reads ever went to the repository.
    expect(stub.calls.filter((c) => c.url.startsWith('/repos/')).every((c) => c.method === 'GET')).toBe(true);
  });

  it('records a denial and continues without access', async () => {
    const claude = scripted(
      reply([tool('request_repo_access', { repository: 'acme/api', reason: 'context' })]),
      reply([tool('read_repo_file', { repository: 'acme/api', path: 'README.md' })]),
      reply([text('OK, without the code then.')]),
    );
    const t = await setup(claude.client);
    const cid = ((await t.turn({ message: 'go' })).events[0] as { id: string }).id;
    const { events: ev } = await t.turn({ conversationId: cid, access: { allow: false } });
    expect(ev.map((e) => e.type)).toEqual(['conversation', 'text', 'done']);
    const denied = (claude.requests[1].messages[2].content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(denied.content).toContain('denied');
    const blocked = (claude.requests[2].messages[4].content as Anthropic.Beta.BetaToolResultBlockParam[])[0];
    expect(blocked).toMatchObject({ is_error: true, content: expect.stringContaining('No access to acme/api') });
    const state = (await t.as(ALICE, { url: `/api/models/${t.model.id}/assistant` })).json();
    expect(state.conversation.items.find((i: { kind: string }) => i.kind === 'access').decision).toBe('denied');
    expect(state.conversation.grants).toEqual([]);
  });

  it('drops a refused reply and reports it', async () => {
    const claude = scripted(reply([text('partial')], 'refusal'));
    const t = await setup(claude.client);
    const { events: ev } = await t.turn({ message: 'something' });
    expect(ev.map((e) => e.type)).toEqual(['conversation', 'error', 'done']);
  });

  it('rejects an invalid model before streaming', async () => {
    const t = await setup(scripted().client);
    const { res } = await t.turn({ message: 'x', content: 'name: [' });
    expect(res.statusCode).toBe(422);
  });

  it('deletes a conversation', async () => {
    const t = await setup(scripted(reply([text('hi')])).client);
    const cid = ((await t.turn({ message: 'x' })).events[0] as { id: string }).id;
    expect((await t.as(ALICE, { method: 'DELETE', url: `/api/models/${t.model.id}/assistant/${cid}` })).statusCode).toBe(204);
    expect((await t.as(ALICE, { url: `/api/models/${t.model.id}/assistant` })).json().conversation).toBeNull();
  });
});
