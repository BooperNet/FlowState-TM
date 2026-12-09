/**
 * Commit and sync for the open model. Both run on the server: the browser
 * sends the YAML (plus any diagram/markdown attachments) and gets back the
 * new GitHub link, or a sync report.
 */
import { useCallback, useState } from 'react';
import { produce } from 'immer';
import type { ThreatModel } from '../../../types/threatModel';
import type { GitHubAction, GitHubDomain, GitHubMetadata, CommitExtraFilesOptions, CommitFile } from '@shared/github/types';
import type { SyncResult } from '@shared/api';
import type { GitHubApiClient } from '../githubApi';
import { isGitHubAuthError } from '../githubApi';
import type { ModelPersistence } from '../../../hooks/useModelPersistence';
import { generateMarkdown } from '../../../hooks/useDiagramExport';
import { updateYamlField } from '../../../utils/yamlParser';
import { commitToGitHub, syncWithGitHub } from '../../../api/models';
import { ApiError, errorMessage } from '../../../api/http';

type ShowToast = (message: string, type: 'success' | 'error' | 'info' | 'warning') => void;

export interface UseGitHubOperationsOptions {
  modelId: string;
  yamlContent: string;
  threatModel: ThreatModel | null;
  githubDomain: GitHubDomain;
  githubMetadata: GitHubMetadata | null;
  setGitHubMetadata: (metadata: GitHubMetadata | null) => void;
  setThreatModel: (model: ThreatModel | null) => void;
  setYamlContent: (content: string) => void;
  loadFromContent: (content: string) => void;
  requirePat: (action: GitHubAction) => Promise<GitHubApiClient | null>;
  invalidateCredentials: () => void;
  closeSettingsModal: () => void;
  captureDiagram: (scale: number) => Promise<string | null | undefined>;
  persistence: ModelPersistence;
  showToast: ShowToast;
}

/** Apply synced control statuses to both the model and the YAML text. */
function applyControlSyncs(model: ThreatModel, yaml: string, syncs: SyncResult['controlsSynced']) {
  let nextYaml = yaml;
  const nextModel = produce(model, (draft) => {
    for (const sync of syncs) {
      const control = draft.controls?.find((c) => c.ref === sync.ref);
      if (!control) continue;
      if (sync.synced && sync.newStatus && sync.newStatus !== control.status) {
        control.status = sync.newStatus;
        nextYaml = updateYamlField(nextYaml, 'controls', sync.ref, 'status', sync.newStatus);
      }
      if (sync.issueMissing) {
        delete control.status_link;
        nextYaml = updateYamlField(nextYaml, 'controls', sync.ref, 'status_link', undefined);
      }
    }
  });
  return { model: nextModel, yaml: nextYaml };
}

export function useGitHubOperations({
  modelId,
  yamlContent,
  threatModel,
  githubDomain,
  githubMetadata,
  setGitHubMetadata,
  setThreatModel,
  setYamlContent,
  loadFromContent,
  requirePat,
  invalidateCredentials,
  closeSettingsModal,
  captureDiagram,
  persistence,
  showToast,
}: UseGitHubOperationsOptions) {
  const [showCommitModal, setShowCommitModal] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null);

  const reportError = useCallback(
    (prefix: string, err: unknown) => {
      if (isGitHubAuthError(err)) {
        invalidateCredentials();
        showToast(`${prefix}: GitHub rejected the stored token. Add a new one in GitHub settings.`, 'error');
      } else {
        showToast(`${prefix}: ${errorMessage(err)}`, 'error');
      }
    },
    [invalidateCredentials, showToast],
  );

  const applySyncs = useCallback(
    (syncs: SyncResult['controlsSynced']) => {
      if (!threatModel || syncs.length === 0) return 0;
      const next = applyControlSyncs(threatModel, yamlContent, syncs);
      setThreatModel(next.model);
      setYamlContent(next.yaml);
      return syncs.filter((s) => s.synced).length;
    },
    [threatModel, yamlContent, setThreatModel, setYamlContent],
  );

  const handleCommitToGitHub = useCallback(async () => {
    if (await requirePat('commit')) setShowCommitModal(true);
  }, [requirePat]);

  /** Called by the commit modal. Throws so the modal can show the error inline. */
  const handleCommit = useCallback(
    async (owner: string, repo: string, branch: string, path: string, message: string, sha?: string, extraFiles?: CommitExtraFilesOptions) => {
      if (!(await persistence.flush())) throw new Error('Save the model before committing (it has unsaved or conflicting changes)');

      const dir = path.slice(0, path.lastIndexOf('/') + 1);
      const baseName = path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/i, '');
      const attachments: CommitFile[] = [];

      let pngIncluded = false;
      if (extraFiles?.includeDiagramImage) {
        const dataUrl = await captureDiagram(3);
        if (dataUrl) {
          attachments.push({ path: `${dir}${baseName}.png`, content: dataUrl.split(',')[1], isBase64: true });
          pngIncluded = true;
        }
      }
      if (extraFiles?.includeMarkdownFile && threatModel) {
        // With a PNG, the markdown references it; otherwise it embeds a Mermaid diagram.
        const title = threatModel.name || baseName;
        let markdown = generateMarkdown(threatModel, title, { domain: githubDomain, owner, repository: repo, branch, path, sha: sha ?? '', loadedAt: Date.now() }, pngIncluded);
        if (pngIncluded) markdown = markdown.replace(`${title.replace(/\s+/g, '_').toLowerCase()}_diagram.png`, `${baseName}.png`);
        attachments.push({ path: `${dir}${baseName}.md`, content: markdown });
      }

      try {
        const content = yamlContent;
        const res = await commitToGitHub(modelId, {
          domain: githubDomain,
          owner,
          repo,
          branch,
          path,
          message,
          sha,
          content,
          baseVersion: persistence.getVersion(),
          attachments,
        });
        persistence.markSynced({ version: res.model.version, updatedAt: res.model.updatedAt, content, github: res.model.github });
        setGitHubMetadata(res.model.github);
        showToast(`Committed ${res.fileCount} file${res.fileCount > 1 ? 's' : ''} to ${owner}/${repo}`, 'success');
      } catch (err) {
        if (isGitHubAuthError(err)) invalidateCredentials();
        if (err instanceof ApiError && err.code === 'conflict') {
          throw new Error('The model was changed in another tab. Reload it before committing.', { cause: err });
        }
        throw err;
      }
    },
    [modelId, yamlContent, threatModel, githubDomain, captureDiagram, persistence, setGitHubMetadata, invalidateCredentials, showToast],
  );

  const handleSyncWithGitHub = useCallback(async () => {
    if (!githubMetadata || !threatModel) {
      showToast('This model is not linked to a GitHub file', 'error');
      return;
    }
    closeSettingsModal();
    if (!(await requirePat('sync'))) return;
    try {
      // Sync reads the saved model, so make sure it is current.
      if (!(await persistence.flush())) throw new Error('the model has unsaved changes that could not be saved');
      const result = await syncWithGitHub(modelId);
      setSyncResult(result);
      if (result.fileConflict) {
        setShowSyncModal(true);
        return;
      }
      const synced = applySyncs(result.controlsSynced);
      const errors = result.controlsSynced.filter((c) => c.error).length;
      showToast(
        result.controlsSynced.length === 0
          ? 'Sync complete: no changes needed'
          : `Sync complete: ${synced} control(s) synced with GitHub issues${errors ? `, ${errors} had errors` : ''}`,
        'success',
      );
    } catch (err) {
      reportError('Failed to sync', err);
    }
  }, [githubMetadata, threatModel, modelId, closeSettingsModal, requirePat, persistence, applySyncs, reportError, showToast]);

  /** The file changed on GitHub and the user chose to load it. */
  const handleSyncModalConfirm = useCallback(async () => {
    setShowSyncModal(false);
    if (!githubMetadata) return;
    try {
      const client = await requirePat('load');
      if (!client) return;
      const { owner, repository, path, branch } = githubMetadata;
      const { content, sha } = await client.getFileContent(owner, repository, path, branch);
      loadFromContent(content);
      setGitHubMetadata({ ...githubMetadata, sha, loadedAt: Date.now() });
      showToast('Loaded latest version from GitHub', 'success');
    } catch (err) {
      reportError('Failed to load latest version', err);
    }
  }, [githubMetadata, requirePat, loadFromContent, setGitHubMetadata, reportError, showToast]);

  /** Keep the local file, but still apply the control statuses. */
  const handleSyncModalCancel = useCallback(() => {
    setShowSyncModal(false);
    const synced = syncResult ? applySyncs(syncResult.controlsSynced) : 0;
    if (synced > 0) showToast(`Control statuses updated (${synced} synced)`, 'success');
  }, [syncResult, applySyncs, showToast]);

  return {
    showCommitModal,
    showSyncModal,
    syncResult,
    handleCommitToGitHub,
    handleCommitModalClose: useCallback(() => setShowCommitModal(false), []),
    handleCommit,
    getCommitApiClient: useCallback(() => requirePat('commit'), [requirePat]),
    handleSyncWithGitHub,
    handleSyncModalConfirm,
    handleSyncModalCancel,
  };
}
