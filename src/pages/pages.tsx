/**
 * Route-level pages. Each resolves a URL to a server model and hands it to the
 * editor, which is keyed by model id so switching models always starts clean.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import type { ModelDetail } from '@shared/api';
import ThreatModelEditor from '../components/ThreatModelEditor';
import { copySharedModel, getModel, listModels } from '../api/models';
import { ApiError, errorMessage } from '../api/http';
import { loadTemplateByPath } from '../utils/templateLoader';
import { useModelActions } from '../hooks/useModelActions';

export function FullPageMessage({ children, error }: { children: React.ReactNode; error?: boolean }): React.JSX.Element {
  return (
    <div className="app-loading" role={error ? 'alert' : 'status'}>
      <div style={error ? { color: 'var(--error-color, #dc2626)', textAlign: 'center' } : undefined}>{children}</div>
    </div>
  );
}

/** `/`: open the most recently edited model, or start a new one. */
export function HomePage(): React.JSX.Element {
  const { openModel, createAndOpen } = useModelActions();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; create only once.
    started.current = true;
    (async () => {
      try {
        const [latest] = await listModels();
        if (latest) {
          openModel(latest.id, { replace: true });
        } else if (!(await createAndOpen(await loadTemplateByPath('empty.yaml'), null, { replace: true }))) {
          setError('Could not create a new threat model.');
        }
      } catch (err) {
        setError(errorMessage(err, 'Could not reach the server.'));
      }
    })();
  }, [openModel, createAndOpen]);

  return error ? <FullPageMessage error>{error}</FullPageMessage> : <FullPageMessage>Loading…</FullPageMessage>;
}

/** `/m/:id`: the editor for one model. */
export function EditorPage(): React.JSX.Element {
  const { id = '' } = useParams<{ id: string }>();
  const [state, setState] = useState<{ id: string; model?: ModelDetail; error?: string; notFound?: boolean }>({ id });

  useEffect(() => {
    const controller = new AbortController();
    getModel(id, controller.signal)
      .then((model) => setState({ id, model }))
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && (err.status === 404 || err.status === 400)) setState({ id, notFound: true });
        else setState({ id, error: errorMessage(err, 'Failed to load threat model') });
      });
    return () => controller.abort();
  }, [id]);

  if (state.id !== id || (!state.model && !state.error && !state.notFound)) {
    return <FullPageMessage>Loading threat model…</FullPageMessage>;
  }
  if (state.notFound) return <Navigate to="/" replace />;
  if (state.error || !state.model) return <FullPageMessage error>{state.error}</FullPageMessage>;
  return <ThreatModelEditor key={state.model.id} model={state.model} />;
}

/** `/s/:token`: copy a shared snapshot into the visitor's own models. */
export function SharePage(): React.JSX.Element {
  const { token = '' } = useParams<{ token: string }>();
  const { openModel } = useModelActions();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    copySharedModel(token)
      .then((model) => openModel(model.id, { replace: true }))
      .catch((err) => setError(err instanceof ApiError && err.status !== 500 ? 'This share link is invalid or has been removed.' : errorMessage(err)));
  }, [token, openModel]);

  return error ? <FullPageMessage error>{error}</FullPageMessage> : <FullPageMessage>Opening shared threat model…</FullPageMessage>;
}
