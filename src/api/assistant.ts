import type { AssistantEvent, AssistantStateResponse, AssistantTurnRequest } from '@shared/assistant/types';
import type { ApiErrorBody } from '@shared/api';
import { api, ApiError } from './http';

export function getAssistantState(modelId: string): Promise<AssistantStateResponse> {
  return api<AssistantStateResponse>('GET', `/models/${encodeURIComponent(modelId)}/assistant`);
}

export function deleteConversation(modelId: string, conversationId: string): Promise<void> {
  return api<void>('DELETE', `/models/${encodeURIComponent(modelId)}/assistant/${encodeURIComponent(conversationId)}`);
}

/**
 * Run one assistant turn, calling `onEvent` for each streamed event.
 * EventSource can't POST, so this reads the text/event-stream body itself.
 */
export async function runAssistantTurn(
  modelId: string,
  body: AssistantTurnRequest,
  onEvent: (event: AssistantEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/models/${encodeURIComponent(modelId)}/assistant/turn`, {
    method: 'POST',
    headers: { 'X-Requested-With': 'flowstate', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok || !res.body) {
    let err: ApiErrorBody | null = null;
    try {
      err = (await res.json()) as ApiErrorBody;
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, err);
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = chunk
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n');
      if (data) onEvent(JSON.parse(data) as AssistantEvent);
    }
  }
}
