import { useCallback, useMemo, useState, type MutableRefObject } from 'react';
import type { ThreatModel } from '../types/threatModel';
import { parseYaml } from '../utils/yamlParser';
import {
  applyProposal as mergeProposal,
  changeStatus,
  diffModels,
  revertChanges,
  type ChangeKind,
  type EntityChange,
} from '@shared/assistant/diff';

/** A change the assistant made that the user hasn't accepted or reverted yet. */
export interface PendingChange extends EntityChange {
  /** `edited`: the user changed it after the proposal; revert leaves it alone. */
  status: 'pending' | 'edited';
}

/** How an entry is highlighted in the Tables, Canvas and YAML tabs. */
export type ChangeMark = ChangeKind | 'edited';

interface PendingState {
  /** The model as the user had it before any change still pending. */
  base: ThreatModel;
  /** The model right after the latest proposal was applied. */
  proposed: ThreatModel;
  changes: EntityChange[];
}

interface Options {
  threatModel: ThreatModel | null;
  threatModelRef: MutableRefObject<ThreatModel | null>;
  /** Replace the editor's model (canvas and tables follow). */
  applyModel: (model: ThreatModel) => void;
  recordState: () => void;
  showToast: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

/**
 * The assistant's proposals as pending changes on the live model. A proposal
 * is applied right away (one undo step); the user then accepts or reverts each
 * change. Accepting only clears the highlight.
 */
export function usePendingChanges({ threatModel, threatModelRef, applyModel, recordState, showToast }: Options) {
  const [state, setState] = useState<PendingState | null>(null);

  const changes: PendingChange[] = useMemo(() => {
    if (!state) return [];
    return state.changes.flatMap((c) => {
      const status = changeStatus(c, state.base, state.proposed, threatModel);
      return status === 'resolved' ? [] : [{ ...c, status }];
    });
  }, [state, threatModel]);

  const marks = useMemo(() => {
    const m = new Map<string, ChangeMark>();
    for (const c of changes) m.set(c.key, c.status === 'edited' ? 'edited' : c.kind);
    return m;
  }, [changes]);

  const replaceModel = useCallback(
    (model: ThreatModel) => {
      recordState();
      applyModel(model);
      setTimeout(recordState, 0);
    },
    [applyModel, recordState],
  );

  /** Apply a proposal the assistant made from `from` (the model when the turn started). */
  const applyProposal = useCallback(
    (content: string, from: ThreatModel) => {
      const current = threatModelRef.current;
      if (!current) return;
      let to: ThreatModel;
      try {
        to = parseYaml(content);
      } catch {
        showToast('The assistant proposed an invalid model; nothing was changed.', 'error');
        return;
      }
      // The base is the live model minus whatever is still pending, so
      // already-accepted changes don't light up again.
      const base = state
        ? revertChanges(current, state.base, state.proposed, changes).model
        : current;
      const { model, skipped } = mergeProposal(current, from, to);
      replaceModel(model);
      setState({ base, proposed: model, changes: diffModels(base, model) });
      if (skipped.length > 0) {
        showToast(`Kept your edits to ${skipped.length} ${skipped.length === 1 ? 'entry' : 'entries'} the assistant also changed.`, 'info');
      }
    },
    [threatModelRef, state, changes, replaceModel, showToast],
  );

  const drop = useCallback((keys: string[] | null) => {
    setState((prev) => {
      if (!prev || keys === null) return null;
      const rest = prev.changes.filter((c) => !keys.includes(c.key));
      return rest.length > 0 ? { ...prev, changes: rest } : null;
    });
  }, []);

  /** Keep changes (all when `keys` is omitted). */
  const accept = useCallback((keys?: string[]) => drop(keys ?? null), [drop]);

  /** Undo changes (all when `keys` is omitted). Entries the user edited since are kept. */
  const revert = useCallback(
    (keys?: string[]) => {
      const current = threatModelRef.current;
      if (!state || !current) return;
      const targets = changes.filter((c) => !keys || keys.includes(c.key));
      const { model, done, skipped } = revertChanges(current, state.base, state.proposed, targets);
      if (done.length > 0) replaceModel(model);
      drop(done);
      if (skipped.length > 0) {
        showToast(
          `${skipped.length} ${skipped.length === 1 ? 'change was' : 'changes were'} edited after the proposal and kept. Undo them by hand or accept them.`,
          'warning',
        );
      }
    },
    [threatModelRef, state, changes, replaceModel, drop, showToast],
  );

  return { changes, marks, applyProposal, accept, revert };
}

export type PendingChangesApi = ReturnType<typeof usePendingChanges>;
