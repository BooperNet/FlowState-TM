import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccessRequest, AssistantEvent, AssistantTurnRequest, ChatItem } from '@shared/assistant/types';
import type { ThreatModel } from '../types/threatModel';
import { deleteConversation, getAssistantState, runAssistantTurn } from '../api/assistant';
import { errorMessage } from '../api/http';

interface Options {
  modelId: string;
  /** The editor's model right now: sent with each turn, and the base its proposal is merged against. */
  snapshot: () => { yaml: string; model: ThreatModel } | null;
  onProposal: (content: string, from: ThreatModel) => void;
}

/** Chat state for the assistant tab; lives in the editor so it survives tab switches. */
export function useAssistant({ modelId, snapshot, onProposal }: Options) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [items, setItems] = useState<ChatItem[]>([]);
  const [pendingAccess, setPendingAccess] = useState<AccessRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const onProposalRef = useRef(onProposal);
  onProposalRef.current = onProposal;

  useEffect(() => {
    let cancelled = false;
    getAssistantState(modelId)
      .then((state) => {
        if (cancelled) return;
        setConfigured(state.configured);
        if (state.conversation) {
          setConversationId(state.conversation.id);
          setItems(state.conversation.items);
          setPendingAccess(state.conversation.pendingAccess);
        }
      })
      .catch((err) => !cancelled && setLoadError(errorMessage(err, 'Could not load the assistant')));
    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [modelId]);

  const run = useCallback(
    async (request: Omit<AssistantTurnRequest, 'content' | 'conversationId'>) => {
      const snap = snapshot();
      if (!snap || busy) return;
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      const add = (item: ChatItem) => setItems((prev) => [...prev, item]);
      const handle = (event: AssistantEvent) => {
        switch (event.type) {
          case 'conversation':
            setConversationId(event.id);
            break;
          case 'text':
            add({ kind: 'assistant', text: event.text });
            break;
          case 'activity':
            add({ kind: 'activity', label: event.label });
            break;
          case 'access_request':
            add({ kind: 'access', request: event.request });
            setPendingAccess(event.request);
            break;
          case 'proposal':
            onProposalRef.current(event.content, snap.model);
            add({ kind: 'proposal', id: event.id, changeCount: event.changeCount });
            break;
          case 'error':
            add({ kind: 'error', message: event.message });
            break;
          case 'done':
            break;
        }
      };
      try {
        await runAssistantTurn(
          modelId,
          { ...request, content: snap.yaml, ...(conversationId ? { conversationId } : {}) },
          handle,
          controller.signal,
        );
      } catch (err) {
        if (!controller.signal.aborted) add({ kind: 'error', message: errorMessage(err, 'The assistant could not answer') });
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
      }
    },
    [modelId, conversationId, busy, snapshot],
  );

  const send = useCallback(
    (message: string) => {
      const text = message.trim();
      if (!text || pendingAccess) return;
      setItems((prev) => [...prev, { kind: 'user', text }]);
      void run({ message: text });
    },
    [run, pendingAccess],
  );

  const decideAccess = useCallback(
    (allow: boolean) => {
      if (!pendingAccess) return;
      setPendingAccess(null);
      setItems((prev) => {
        const idx = prev.findLastIndex((i) => i.kind === 'access' && !i.decision);
        if (idx < 0) return prev;
        const next = [...prev];
        next[idx] = { ...(prev[idx] as Extract<ChatItem, { kind: 'access' }>), decision: allow ? 'allowed' : 'denied' };
        return next;
      });
      void run({ access: { allow } });
    },
    [run, pendingAccess],
  );

  /** Stop waiting for the current answer. */
  const stop = useCallback(() => abortRef.current?.abort(), []);

  const newChat = useCallback(async () => {
    abortRef.current?.abort();
    if (conversationId) {
      try {
        await deleteConversation(modelId, conversationId);
      } catch {
        // Already gone, or still finishing; a new chat starts either way.
      }
    }
    setConversationId(null);
    setItems([]);
    setPendingAccess(null);
  }, [modelId, conversationId]);

  return { configured, loadError, items, pendingAccess, busy, send, decideAccess, stop, newChat };
}

export type AssistantApi = ReturnType<typeof useAssistant>;
