import React, { useState, useCallback, useRef, useEffect, useMemo, useImperativeHandle, forwardRef } from 'react';
import { SaveConflictModal } from './SaveConflictModal';
import { ConnectModal } from '../../integrations/github/modals/ConnectModal';
import { GitHubSettingsModal } from '../../integrations/github/modals/GitHubSettingsModal';
import { GitHubCommitModal } from '../../integrations/github/modals/GitHubCommitModal';
import { GitHubSyncModal } from '../../integrations/github/modals/GitHubSyncModal';
import { FileBrowser, type SourceType } from '../filebrowser/FileBrowser';
import { GitHubLoadModalWrapper } from '../../integrations/github/modals/GitHubLoadModalWrapper';
import { loadTemplateByPath } from '../../utils/templateLoader';
import type { GitHubMetadata, GitHubAction, CommitExtraFilesOptions } from '@shared/github/types';
import type { GitHubDomain } from '@shared/github/domains';
import type { ModelDetail, SyncResult } from '@shared/api';
import type { GitHubApiClient } from '../../integrations/github/githubApi';

// Module-level timestamp used as fallback for date fields — avoids impure Date.now() calls during render
const MODULE_INIT_TIMESTAMP = Date.now();

export interface ModalLayerHandle {
  /** Start a new model from `source` (or open the matching browser). */
  openNewModelFlow: (source: SourceType) => void;
  /** Ask the user how to resolve a save conflict with `current` (the server copy). */
  showSaveConflict: (current: ModelDetail) => void;
}

export interface ConflictHandlers {
  keepMine: (current: ModelDetail) => void;
  loadServer: (current: ModelDetail) => void;
  saveCopy: () => void;
}

export interface ModalLayerProps {
  currentModelId: string;
  /** Save pending edits before switching to another model. */
  flush: () => Promise<boolean>;
  onCreateModel: (content: string, github?: GitHubMetadata | null) => Promise<boolean>;
  onOpenModel: (id: string) => void;
  conflictHandlers: ConflictHandlers;
  showToast: (message: string, type: 'success' | 'error' | 'warning' | 'info') => void;

  // PAT modal (state owned by useGitHubIntegration)
  isConnectModalOpen: boolean;
  connectAction: GitHubAction | null;
  githubDomain: GitHubDomain;
  onStartConnect: () => void;
  onCloseConnectModal: () => void;
  onChangeDomain: (domain: GitHubDomain) => void;
  isConnecting: boolean;
  connectError: string | null;

  // Settings modal
  isSettingsModalOpen: boolean;
  githubMetadata: GitHubMetadata | null;
  onCloseSettingsModal: () => void;
  onCredentialsChanged: () => void;
  onSyncWithGitHub?: () => void;

  // Sync modal
  showSyncModal: boolean;
  syncResult: SyncResult | null;
  onSyncModalConfirm: () => void;
  onSyncModalCancel: () => void;
  canUndoForSync: boolean;

  // Commit modal
  showCommitModal: boolean;
  getCommitApiClient: () => Promise<GitHubApiClient | null>;
  onCommitModalClose: () => void;
  onCommit: (owner: string, repo: string, branch: string, path: string, commitMessage: string, sha?: string, extraFiles?: CommitExtraFilesOptions) => Promise<void>;

  requireConnection: (action: GitHubAction) => Promise<GitHubApiClient | null>;

  // File browser chrome
  isDarkMode: boolean;
  onDarkModeChange: (dark: boolean) => void;
  onGenerateShareLink: () => void;

  threatModel: { name?: string } | null;
}

const isModelFile = (name: string) => /\.(ya?ml|json)$/i.test(name);

export const ModalLayer = forwardRef<ModalLayerHandle, ModalLayerProps>(function ModalLayer(props, ref) {
  const {
    currentModelId,
    flush,
    onCreateModel,
    onOpenModel,
    conflictHandlers,
    showToast,
    isConnectModalOpen,
    connectAction,
    githubDomain,
    onStartConnect,
    onCloseConnectModal,
    onChangeDomain,
    isConnecting,
    connectError,
    isSettingsModalOpen,
    githubMetadata,
    onCloseSettingsModal,
    onCredentialsChanged,
    onSyncWithGitHub,
    showSyncModal,
    syncResult,
    onSyncModalConfirm,
    onSyncModalCancel,
    canUndoForSync,
    showCommitModal,
    getCommitApiClient,
    onCommitModalClose,
    onCommit,
    requireConnection,
    isDarkMode,
    onDarkModeChange,
    onGenerateShareLink,
    threatModel,
  } = props;

  const [browserSource, setBrowserSource] = useState<'templates' | 'saved' | 'github' | null>(null);
  const [conflict, setConflict] = useState<ModelDetail | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef(0);

  /** Read a local file and store it as a new model. */
  const importFile = useCallback(
    async (file: File) => {
      if (!isModelFile(file.name)) {
        showToast('Please choose a .yaml, .yml, or .json file', 'error');
        return;
      }
      await flush();
      await onCreateModel(await file.text());
    },
    [flush, onCreateModel, showToast],
  );

  useImperativeHandle(
    ref,
    () => ({
      openNewModelFlow(source: SourceType) {
        if (source === 'empty') {
          void (async () => {
            await flush();
            try {
              await onCreateModel(await loadTemplateByPath('empty.yaml'));
            } catch {
              showToast('Failed to load empty template', 'error');
            }
          })();
        } else if (source === 'upload') {
          fileInputRef.current?.click();
        } else {
          setBrowserSource(source);
        }
      },
      showSaveConflict(current: ModelDetail) {
        setConflict(current);
      },
    }),
    [flush, onCreateModel, showToast],
  );

  const closeBrowser = useCallback(() => setBrowserSource(null), []);

  const handleTemplateSelect = useCallback(
    async (content: string) => {
      await flush();
      if (await onCreateModel(content)) setBrowserSource(null);
    },
    [flush, onCreateModel],
  );

  const handleSavedModelSelect = useCallback(
    async (id: string) => {
      setBrowserSource(null);
      if (id === currentModelId) return;
      await flush();
      onOpenModel(id);
    },
    [currentModelId, flush, onOpenModel],
  );

  const handleGitHubFileSelect = useCallback(
    async (content: string, metadata: GitHubMetadata) => {
      await flush();
      if (await onCreateModel(content, metadata)) setBrowserSource(null);
    },
    [flush, onCreateModel],
  );

  const handleGitHubError = useCallback((error: string) => showToast(error, 'error'), [showToast]);

  const handleFileUpload = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      if (file) void importFile(file);
      event.currentTarget.value = '';
    },
    [importFile],
  );

  const resolveConflict = useCallback(
    (action: 'keepMine' | 'loadServer' | 'saveCopy') => {
      const current = conflict;
      setConflict(null);
      if (!current) return;
      if (action === 'saveCopy') conflictHandlers.saveCopy();
      else conflictHandlers[action](current);
    },
    [conflict, conflictHandlers],
  );

  // Drop a YAML file anywhere to import it as a new model.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current++;
      setIsFileDragOver(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
      if (dragCounterRef.current === 0) setIsFileDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragCounterRef.current = 0;
      setIsFileDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) void importFile(file);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [importFile]);

  const remoteUpdatedAt = useMemo(
    () => syncResult?.fileUpdatedAt || new Date(MODULE_INIT_TIMESTAMP).toISOString(),
    [syncResult?.fileUpdatedAt],
  );
  const localLoadedAt = useMemo(
    () => new Date(githubMetadata?.loadedAt || MODULE_INIT_TIMESTAMP).toISOString(),
    [githubMetadata?.loadedAt],
  );

  return (
    <>
      <input ref={fileInputRef} type="file" accept=".yaml,.yml,.json" onChange={handleFileUpload} style={{ display: 'none' }} />

      {conflict && (
        <SaveConflictModal
          serverUpdatedAt={conflict.updatedAt}
          onKeepMine={() => resolveConflict('keepMine')}
          onLoadServer={() => resolveConflict('loadServer')}
          onSaveCopy={() => resolveConflict('saveCopy')}
        />
      )}

      {isConnectModalOpen && connectAction && (
        <ConnectModal
          action={connectAction}
          domain={githubDomain}
          onConnect={onStartConnect}
          onCancel={onCloseConnectModal}
          onChangeDomain={onChangeDomain}
          isConnecting={isConnecting}
          error={connectError || undefined}
        />
      )}

      {isSettingsModalOpen && (
        <GitHubSettingsModal
          domain={githubDomain}
          onDomainChange={onChangeDomain}
          githubMetadata={githubMetadata}
          onClose={onCloseSettingsModal}
          onCredentialsChanged={onCredentialsChanged}
          onSync={onSyncWithGitHub}
        />
      )}

      {showSyncModal && syncResult && (
        <GitHubSyncModal
          onConfirm={onSyncModalConfirm}
          onCancel={onSyncModalCancel}
          hasLocalChanges={canUndoForSync}
          remoteUpdatedAt={remoteUpdatedAt}
          localLoadedAt={localLoadedAt}
        />
      )}

      {showCommitModal && (
        <GitHubCommitModal
          isOpen={showCommitModal}
          metadata={githubMetadata}
          threatModelName={threatModel?.name || 'Untitled'}
          domain={githubDomain}
          getApiClient={getCommitApiClient}
          onClose={onCommitModalClose}
          onCommit={onCommit}
        />
      )}

      {browserSource && browserSource !== 'github' && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 10001, background: 'var(--bg-primary)' }}>
          <FileBrowser
            source={browserSource}
            currentModelId={currentModelId}
            onTemplateSelect={handleTemplateSelect}
            onModelSelect={handleSavedModelSelect}
            onBack={closeBrowser}
            isDarkMode={isDarkMode}
            onDarkModeChange={onDarkModeChange}
            onGenerateShareLink={onGenerateShareLink}
          />
        </div>
      )}

      {browserSource === 'github' && (
        <GitHubLoadModalWrapper
          domain={githubDomain}
          onFileSelect={handleGitHubFileSelect}
          onBack={closeBrowser}
          onError={handleGitHubError}
          requireConnection={requireConnection}
        />
      )}

      {isFileDragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-content">
            <div className="drop-overlay-icon">📄</div>
            <div className="drop-overlay-text">Drop file to import</div>
          </div>
        </div>
      )}
    </>
  );
});
