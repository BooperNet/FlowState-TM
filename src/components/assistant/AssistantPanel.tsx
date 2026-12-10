import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUp, Check, FolderGit2, LoaderCircle, RotateCcw, Sparkles, Square, SquarePen } from 'lucide-react';
import type { ChatItem } from '@shared/assistant/types';
import type { ChangeTarget } from '@shared/assistant/diff';
import type { AssistantApi } from '../../hooks/useAssistant';
import type { PendingChange, PendingChangesApi } from '../../hooks/usePendingChanges';
import './AssistantPanel.css';

interface AssistantPanelProps {
  assistant: AssistantApi;
  pending: PendingChangesApi;
}

const SUGGESTIONS = [
  'Review this model and point out gaps',
  'Find threats for the data flows that cross a boundary',
  'Suggest controls for threats that have none',
];

const TARGET_LABEL: Record<ChangeTarget, string> = {
  model: 'Model',
  assets: 'Asset',
  components: 'Component',
  data_flows: 'Data flow',
  boundaries: 'Boundary',
  threats: 'Threat',
  controls: 'Control',
};

const KIND_SIGN = { added: '+', changed: '~', removed: '−' } as const;

export default function AssistantPanel({ assistant, pending }: AssistantPanelProps): React.JSX.Element {
  const { configured, loadError, items, busy, pendingAccess } = assistant;
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const openAccessIdx = items.findLastIndex((i) => i.kind === 'access' && !i.decision);

  // Follow new messages.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [items.length, busy]);

  const submit = (text = draft) => {
    if (!text.trim() || busy || pendingAccess) return;
    assistant.send(text);
    setDraft('');
  };

  if (loadError) return <div className="assistant-panel assistant-notice" role="alert">{loadError}</div>;
  if (configured === false) {
    return (
      <div className="assistant-panel assistant-notice">
        <Sparkles size={20} />
        <p>The assistant isn't set up on this server: it needs a Claude API key (<code>ANTHROPIC_API_KEY</code>).</p>
      </div>
    );
  }

  return (
    <div className="assistant-panel">
      <div className="assistant-toolbar">
        <span className="assistant-title">
          <Sparkles size={14} /> Assistant
        </span>
        <button className="assistant-icon-button" onClick={() => void assistant.newChat()} disabled={items.length === 0} title="New chat">
          <SquarePen size={14} />
        </button>
      </div>

      <div className="assistant-messages" ref={scrollRef}>
        {items.length === 0 && configured && (
          <div className="assistant-empty">
            <p>
              Ask about this threat model. Changes the assistant suggests are applied as pending, highlighted in the other
              tabs, and kept only when you accept them.
            </p>
            <div className="assistant-suggestions">
              {SUGGESTIONS.map((s) => (
                <button key={s} onClick={() => submit(s)} disabled={busy}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {items.map((item, i) => (
          <ChatEntry key={i} item={item} active={!!pendingAccess && i === openAccessIdx} onDecide={assistant.decideAccess} />
        ))}
        {busy && (
          <div className="assistant-working">
            <LoaderCircle size={14} className="assistant-spin" /> Working…
          </div>
        )}
      </div>

      {pending.changes.length > 0 && <PendingChanges pending={pending} />}

      <form
        className="assistant-input"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={pendingAccess ? 'Answer the access request first' : 'Ask the assistant…'}
          disabled={!configured || !!pendingAccess}
          rows={3}
          aria-label="Message to the assistant"
        />
        {busy ? (
          <button type="button" className="assistant-send" onClick={assistant.stop} title="Stop">
            <Square size={14} />
          </button>
        ) : (
          <button type="submit" className="assistant-send" disabled={!draft.trim() || !!pendingAccess} title="Send (Enter)">
            <ArrowUp size={16} />
          </button>
        )}
      </form>
    </div>
  );
}

function ChatEntry({ item, active, onDecide }: { item: ChatItem; active: boolean; onDecide: (allow: boolean) => void }) {
  switch (item.kind) {
    case 'user':
      return <div className="assistant-msg assistant-msg--user">{item.text}</div>;
    case 'assistant':
      return (
        <div className="assistant-msg assistant-msg--assistant">
          <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
            {item.text}
          </ReactMarkdown>
        </div>
      );
    case 'activity':
      return <div className="assistant-activity">{item.label}</div>;
    case 'proposal':
      return (
        <div className="assistant-activity assistant-activity--proposal">
          Proposed {item.changeCount} {item.changeCount === 1 ? 'change' : 'changes'}
        </div>
      );
    case 'error':
      return (
        <div className="assistant-error" role="alert">
          {item.message}
        </div>
      );
    case 'access':
      return (
        <div className="assistant-access">
          <div className="assistant-access-head">
            <FolderGit2 size={16} />
            <span>
              Read access to <strong>{item.request.repository}</strong>?
            </span>
          </div>
          <p className="assistant-access-reason">{item.request.reason}</p>
          {item.decision ? (
            <div className={`assistant-access-decision assistant-access-decision--${item.decision}`}>
              {item.decision === 'allowed' ? 'Allowed for this chat (read only)' : 'Denied'}
            </div>
          ) : active ? (
            <div className="assistant-access-actions">
              <button className="assistant-button" onClick={() => onDecide(false)}>
                Deny
              </button>
              <button className="assistant-button assistant-button--primary" onClick={() => onDecide(true)}>
                Allow read access
              </button>
            </div>
          ) : null}
        </div>
      );
  }
}

function PendingChanges({ pending }: { pending: PendingChangesApi }) {
  const { changes } = pending;
  return (
    <section className="assistant-pending" aria-label="Pending changes">
      <div className="assistant-pending-head">
        <span>
          {changes.length} pending {changes.length === 1 ? 'change' : 'changes'}
        </span>
        <div className="assistant-pending-actions">
          <button className="assistant-button" onClick={() => pending.revert()}>
            <RotateCcw size={13} /> Revert all
          </button>
          <button className="assistant-button assistant-button--primary" onClick={() => pending.accept()}>
            <Check size={13} /> Accept all
          </button>
        </div>
      </div>
      <ul className="assistant-pending-list">
        {changes.map((c) => (
          <PendingRow key={c.key} change={c} pending={pending} />
        ))}
      </ul>
    </section>
  );
}

function PendingRow({ change: c, pending }: { change: PendingChange; pending: PendingChangesApi }) {
  const detail = c.status === 'edited' ? 'edited by you since' : c.kind === 'changed' ? c.fields.join(', ') : c.kind;
  return (
    <li className={`assistant-pending-row ai-change--${c.status === 'edited' ? 'edited' : c.kind}`}>
      <span className="assistant-pending-sign" aria-hidden>
        {KIND_SIGN[c.kind]}
      </span>
      <span className="assistant-pending-text">
        <span className="assistant-pending-type">{TARGET_LABEL[c.target]}</span> {c.label}
        <span className="assistant-pending-detail">{detail}</span>
      </span>
      <button
        className="assistant-icon-button"
        onClick={() => pending.revert([c.key])}
        disabled={c.status === 'edited'}
        title={c.status === 'edited' ? 'You edited this since; undo it by hand' : 'Revert'}
        aria-label={`Revert ${c.label}`}
      >
        <RotateCcw size={13} />
      </button>
      <button className="assistant-icon-button" onClick={() => pending.accept([c.key])} title="Accept" aria-label={`Accept ${c.label}`}>
        <Check size={13} />
      </button>
    </li>
  );
}
