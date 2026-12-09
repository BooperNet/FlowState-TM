import { useCallback, type RefObject } from 'react';
import type { ThreatModel } from '../types/threatModel';
import type { GitHubMetadata } from '@shared/github/types';
import type { YamlEditorRef } from '../components/YamlEditor';
import { useDiagramExport, generateMarkdown } from './useDiagramExport';
import { shareModel } from '../api/models';
import { errorMessage } from '../api/http';

const shareUrl = (token: string) => `${window.location.origin}${import.meta.env.BASE_URL}s/${token}`;

interface UseExportActionsParams {
  modelId: string;
  /** Save pending edits first, so the shared snapshot matches the screen. */
  flush: () => Promise<boolean>;
  threatModel: ThreatModel | null;
  yamlContent: string;
  isDarkMode: boolean;
  githubMetadata: GitHubMetadata | null;
  yamlEditorRef: RefObject<YamlEditorRef | null>;
  showToast: (message: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

export function useExportActions({
  modelId,
  flush,
  threatModel,
  yamlContent,
  isDarkMode,
  githubMetadata,
  yamlEditorRef,
  showToast,
}: UseExportActionsParams) {
  const { captureDiagram, handleDownloadFolder, handleCopyToConfluence, handleCopyDiagramToClipboard } =
    useDiagramExport(threatModel, isDarkMode, githubMetadata);

  const handleDownloadFolderClick = useCallback(async (): Promise<void> => {
    // Get content from YAML editor if available (includes unsaved changes), otherwise use state
    const content = yamlEditorRef.current?.getContent() || yamlContent;
    if (content) {
      await handleDownloadFolder(content);
    }
  }, [yamlContent, handleDownloadFolder, yamlEditorRef]);

  const handleCopyToConfluenceClick = useCallback(async (): Promise<void> => {
    // Include a share link so readers can open an editable copy; skip it if sharing fails.
    let editUrl: string | undefined;
    try {
      if (await flush()) editUrl = shareUrl(await shareModel(modelId));
    } catch {
      editUrl = undefined;
    }
    const success = await handleCopyToConfluence(editUrl);
    if (success) {
      showToast('Confluence markup copied to clipboard! Paste into an empty Confluence page.', 'success');
    } else {
      showToast('Failed to copy to clipboard', 'error');
    }
  }, [handleCopyToConfluence, flush, modelId, showToast]);

  const handleCopyDiagramToClipboardClick = useCallback(async (): Promise<void> => {
    const success = await handleCopyDiagramToClipboard();
    if (success) {
      showToast('Data Flow Diagram image copied to clipboard!', 'success');
    } else {
      showToast('Failed to copy diagram to clipboard', 'error');
    }
  }, [handleCopyDiagramToClipboard, showToast]);

  const handleCopyAsYamlClick = useCallback(async (): Promise<void> => {
    try {
      // Get content from YAML editor if available (includes unsaved changes), otherwise use state
      const content = yamlEditorRef.current?.getContent() || yamlContent;
      if (!content) {
        showToast('No content to copy', 'error');
        return;
      }
      await navigator.clipboard.writeText(content);
      showToast('YAML copied to clipboard!', 'success');
    } catch (error) {
      console.error('Failed to copy YAML to clipboard:', error);
      showToast('Failed to copy YAML to clipboard', 'error');
    }
  }, [yamlContent, showToast, yamlEditorRef]);

  const handleCopyAsMarkdownClick = useCallback(async (): Promise<void> => {
    try {
      if (!threatModel) {
        showToast('No threat model to export', 'error');
        return;
      }
      
      // Generate markdown from the threat model (with embedded diagram, not PNG reference)
      const markdown = generateMarkdown(threatModel, undefined, githubMetadata, false);
      
      await navigator.clipboard.writeText(markdown);
      showToast('Markdown copied to clipboard!', 'success');
    } catch (error) {
      console.error('Failed to copy markdown to clipboard:', error);
      showToast('Failed to copy markdown to clipboard', 'error');
    }
  }, [threatModel, githubMetadata, showToast]);

  const handleGenerateShareLink = useCallback(async () => {
    try {
      if (!(await flush())) {
        showToast('Save your changes before sharing', 'error');
        return;
      }
      const token = await shareModel(modelId);
      const url = shareUrl(token);
      await navigator.clipboard.writeText(url);
      showToast('Share link copied. Anyone with access to FlowState who opens it gets their own copy.', 'success');
    } catch (error) {
      showToast(`Failed to create share link: ${errorMessage(error)}`, 'error');
    }
  }, [modelId, flush, showToast]);

  /** Plain YAML download (the ZIP export also includes diagram and markdown). */
  const handleDownloadYamlClick = useCallback(() => {
    const content = yamlEditorRef.current?.getContent() || yamlContent;
    if (!content) return;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(threatModel?.name || 'threat_model').replace(/[^\w.-]+/g, '_')}.yaml`;
    a.click();
    URL.revokeObjectURL(url);
  }, [yamlContent, threatModel?.name, yamlEditorRef]);

  return {
    captureDiagram,
    handleDownloadFolderClick,
    handleCopyToConfluenceClick,
    handleCopyDiagramToClipboardClick,
    handleCopyAsYamlClick,
    handleCopyAsMarkdownClick,
    handleGenerateShareLink,
    handleDownloadYamlClick,
  };
}
