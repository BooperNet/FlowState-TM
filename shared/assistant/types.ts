/**
 * Wire types for the assistant tab. A turn is a POST that answers with a
 * text/event-stream of AssistantEvent objects.
 */

export interface AssistantTurnRequest {
  /** Omit to start a new conversation. */
  conversationId?: string;
  /** The editor's current model (YAML). The assistant edits a copy of it. */
  content: string;
  /** A new user message. Exactly one of `message` and `access` is set. */
  message?: string;
  /** Answer to the pending repository access request. */
  access?: { allow: boolean };
}

export interface AccessRequest {
  /** "owner/repo" */
  repository: string;
  reason: string;
}

export type AssistantEvent =
  | { type: 'conversation'; id: string }
  | { type: 'text'; text: string }
  | { type: 'activity'; label: string }
  | { type: 'access_request'; request: AccessRequest }
  | { type: 'proposal'; id: string; content: string; changeCount: number }
  | { type: 'error'; message: string }
  | { type: 'done' };

/** What the chat shows, kept with the conversation so it survives a reload. */
export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'activity'; label: string }
  | { kind: 'access'; request: AccessRequest; decision?: 'allowed' | 'denied' }
  | { kind: 'proposal'; id: string; changeCount: number }
  | { kind: 'error'; message: string };

export interface AssistantConversation {
  id: string;
  items: ChatItem[];
  /** Set while the assistant waits for an access decision. */
  pendingAccess: AccessRequest | null;
  /** Repositories the user allowed in this conversation. */
  grants: string[];
}

export interface AssistantStateResponse {
  /** False when the server has no Anthropic API key. */
  configured: boolean;
  /** The model's latest conversation, if any. */
  conversation: AssistantConversation | null;
}
