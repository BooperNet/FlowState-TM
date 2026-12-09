/**
 * Keeps the open model in sync with the server.
 *
 * - Autosaves (debounced) whenever the YAML or GitHub link changes.
 * - Saves carry the last known version; a 409 means another tab or device
 *   saved first, and is surfaced as a conflict instead of overwriting it.
 * - When the tab becomes visible again it checks for a newer version: a clean
 *   editor reloads it, a dirty one gets the conflict prompt.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitHubMetadata } from '@shared/github/types';
import type { ModelDetail } from '@shared/api';
import { getModel, saveModel } from '../api/models';
import { errorMessage } from '../api/http';

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

export interface UseModelPersistenceOptions {
  modelId: string;
  initial: ModelDetail;
  yamlContent: string;
  githubMetadata: GitHubMetadata | null;
  /** False until the editor has loaded `initial`; nothing is compared or saved before that. */
  enabled?: boolean;
  /** Called when the server holds a newer version that conflicts with local edits. */
  onConflict: (current: ModelDetail) => void;
  /** Called when a newer version arrived while there were no local edits. */
  onRemoteUpdate: (current: ModelDetail) => void;
  onSaveError?: (message: string) => void;
  debounceMs?: number;
}

export interface ModelPersistence {
  status: SaveStatus;
  lastSavedAt: number;
  errorMessage: string | null;
  /** Save now if there are unsaved changes. Resolves false if the save failed or conflicted. */
  flush: () => Promise<boolean>;
  /** Current server version this editor is based on. */
  getVersion: () => number;
  /**
   * Adopt a server state as the new baseline (after a reload, a commit, or
   * resolving a conflict). Pass the content the editor now shows.
   */
  markSynced: (state: { version: number; updatedAt: number; content: string; github: GitHubMetadata | null }) => void;
  /** Resolve a conflict by overwriting the server copy with the local one. */
  overwriteServer: (serverVersion: number) => Promise<boolean>;
}

const githubKey = (g: GitHubMetadata | null) => (g ? JSON.stringify(g) : '');

export function useModelPersistence({
  modelId,
  initial,
  yamlContent,
  githubMetadata,
  enabled = true,
  onConflict,
  onRemoteUpdate,
  onSaveError,
  debounceMs = 1000,
}: UseModelPersistenceOptions): ModelPersistence {
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [lastSavedAt, setLastSavedAt] = useState(initial.updatedAt);
  const [error, setError] = useState<string | null>(null);

  const versionRef = useRef(initial.version);
  const savedContentRef = useRef(initial.content);
  const savedGithubRef = useRef(githubKey(initial.github));
  const conflictRef = useRef(false);
  const inflightRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Latest values for use inside async callbacks without re-subscribing.
  const latest = useRef({ yamlContent, githubMetadata, enabled, onConflict, onRemoteUpdate, onSaveError });
  latest.current = { yamlContent, githubMetadata, enabled, onConflict, onRemoteUpdate, onSaveError };

  const isDirty = () =>
    latest.current.enabled &&
    (latest.current.yamlContent !== savedContentRef.current || githubKey(latest.current.githubMetadata) !== savedGithubRef.current);

  const save = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // One save at a time; a change made meanwhile is picked up afterwards.
    while (inflightRef.current) await inflightRef.current;
    if (conflictRef.current) return false;
    if (!isDirty()) {
      setStatus((s) => (s === 'dirty' ? 'saved' : s));
      return true;
    }

    const content = latest.current.yamlContent;
    const github = latest.current.githubMetadata;
    setStatus('saving');
    const run = (async () => {
      try {
        const result = await saveModel(modelId, { content, baseVersion: versionRef.current, github });
        if (!result.ok) {
          conflictRef.current = true;
          setStatus('conflict');
          latest.current.onConflict(result.current);
          return false;
        }
        versionRef.current = result.saved.version;
        savedContentRef.current = content;
        savedGithubRef.current = githubKey(github);
        setLastSavedAt(result.saved.updatedAt);
        setError(null);
        setStatus(isDirty() ? 'dirty' : 'saved');
        return true;
      } catch (err) {
        const message = errorMessage(err, 'Save failed');
        setError(message);
        setStatus('error');
        latest.current.onSaveError?.(message);
        return false;
      }
    })();
    inflightRef.current = run;
    try {
      return await run;
    } finally {
      inflightRef.current = null;
    }
  }, [modelId]);

  // Debounced autosave on every change.
  useEffect(() => {
    if (conflictRef.current) return;
    if (!isDirty()) {
      // Back to the saved content (e.g. undo): nothing to save.
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      setStatus((s) => (s === 'dirty' ? 'saved' : s));
      return;
    }
    setStatus((s) => (s === 'saving' ? s : 'dirty'));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void save();
    }, debounceMs);
  }, [yamlContent, githubMetadata, enabled, debounceMs, save]);

  // Check for a newer server version when the tab comes back into view.
  useEffect(() => {
    let controller: AbortController | null = null;
    const check = async () => {
      if (document.visibilityState !== 'visible' || conflictRef.current || inflightRef.current) return;
      controller?.abort();
      controller = new AbortController();
      try {
        const current = await getModel(modelId, controller.signal);
        if (current.version <= versionRef.current || inflightRef.current) return;
        if (isDirty()) {
          conflictRef.current = true;
          setStatus('conflict');
          latest.current.onConflict(current);
        } else {
          latest.current.onRemoteUpdate(current);
        }
      } catch {
        // Offline or aborted: the next save will surface any problem.
      }
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      controller?.abort();
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [modelId]);

  // Leaving the page: try to send pending edits and ask the browser to confirm.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isDirty() && !inflightRef.current) return;
      void save();
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [save]);

  // Switching to another model inside the app unmounts the editor: save first.
  useEffect(() => () => void save(), [save]);

  const markSynced = useCallback<ModelPersistence['markSynced']>((state) => {
    versionRef.current = state.version;
    savedContentRef.current = state.content;
    savedGithubRef.current = githubKey(state.github);
    conflictRef.current = false;
    setLastSavedAt(state.updatedAt);
    setError(null);
    setStatus('saved');
  }, []);

  const overwriteServer = useCallback(
    async (serverVersion: number) => {
      versionRef.current = serverVersion;
      conflictRef.current = false;
      savedContentRef.current = ''; // force a save even if content matches the old baseline
      return save();
    },
    [save],
  );

  return {
    status,
    lastSavedAt,
    errorMessage: error,
    flush: save,
    getVersion: useCallback(() => versionRef.current, []),
    markSynced,
    overwriteServer,
  };
}
