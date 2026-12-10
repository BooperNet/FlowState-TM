import type Anthropic from '@anthropic-ai/sdk';
import type { Db } from '../db.ts';
import { randomId } from '../crypto.ts';
import type { AccessRequest, AssistantConversation, ChatItem } from '@shared/assistant/types';

/** A turn stopped at request_repo_access; resumed when the user decides. */
export interface PendingAccess {
  request: AccessRequest;
  toolUseId: string;
  /** Results of the other tool calls in the same assistant message. */
  otherResults: Anthropic.Beta.BetaToolResultBlockParam[];
}

export interface Conversation {
  id: string;
  owner: string;
  modelId: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  items: ChatItem[];
  grants: string[];
  pending: PendingAccess | null;
  /** Hash of the model text last shown to Claude, so unchanged models aren't resent. */
  modelHash: string | null;
}

interface Row {
  id: string;
  owner: string;
  model_id: string;
  messages: string;
  items: string;
  grants: string;
  pending: string | null;
  model_hash: string | null;
}

function fromRow(row: Row): Conversation {
  return {
    id: row.id,
    owner: row.owner,
    modelId: row.model_id,
    messages: JSON.parse(row.messages) as Conversation['messages'],
    items: JSON.parse(row.items) as ChatItem[],
    grants: JSON.parse(row.grants) as string[],
    pending: row.pending ? (JSON.parse(row.pending) as PendingAccess) : null,
    modelHash: row.model_hash,
  };
}

export function toWire(c: Conversation): AssistantConversation {
  return { id: c.id, items: c.items, pendingAccess: c.pending?.request ?? null, grants: c.grants };
}

/** Conversations, scoped by owner on every query like models. */
export class ConversationStore {
  private readonly db: Db;
  private readonly now: () => number;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  latest(owner: string, modelId: string): Conversation | null {
    const row = this.db
      .prepare('SELECT * FROM assistant_conversations WHERE owner = ? AND model_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(owner, modelId) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  get(owner: string, modelId: string, id: string): Conversation | null {
    const row = this.db
      .prepare('SELECT * FROM assistant_conversations WHERE owner = ? AND model_id = ? AND id = ?')
      .get(owner, modelId, id) as Row | undefined;
    return row ? fromRow(row) : null;
  }

  create(owner: string, modelId: string): Conversation {
    const c: Conversation = { id: randomId(), owner, modelId, messages: [], items: [], grants: [], pending: null, modelHash: null };
    const now = this.now();
    this.db
      .prepare(
        'INSERT INTO assistant_conversations (id, owner, model_id, messages, items, grants, pending, model_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)',
      )
      .run(c.id, owner, modelId, '[]', '[]', '[]', now, now);
    return c;
  }

  save(c: Conversation): void {
    this.db
      .prepare(
        'UPDATE assistant_conversations SET messages = ?, items = ?, grants = ?, pending = ?, model_hash = ?, updated_at = ? WHERE owner = ? AND id = ?',
      )
      .run(
        JSON.stringify(c.messages),
        JSON.stringify(c.items),
        JSON.stringify(c.grants),
        c.pending ? JSON.stringify(c.pending) : null,
        c.modelHash,
        this.now(),
        c.owner,
        c.id,
      );
  }

  delete(owner: string, modelId: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM assistant_conversations WHERE owner = ? AND model_id = ? AND id = ?').run(owner, modelId, id).changes) > 0;
  }
}
