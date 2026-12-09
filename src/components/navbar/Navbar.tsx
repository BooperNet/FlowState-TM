import React from 'react';
import { BookDashed, Download, FileText, Settings, Save, Code2, Moon, Sun, Undo2, Redo2, Plus, Wand2, Upload, FolderOpen, GitBranch, FolderGit2, Cloud, CopyPlus, Link, Copy, Image, HelpCircle, Bug, Lightbulb } from 'lucide-react';
import { NavbarDropdown } from './NavbarDropdown';
import type { SourceType } from '../filebrowser/FileBrowser';
import type { SaveStatus } from '../../hooks/useModelPersistence';
import type { GitHubMetadata } from '@shared/github/types';
import { REPO_URL } from '../../config';

import './Navbar.css';

export interface NavbarProps {
  isDarkMode: boolean;
  canUndo: boolean;
  canRedo: boolean;
  saveStatus: SaveStatus;
  lastSavedAt: number;
  saveError?: string | null;
  githubMetadata: GitHubMetadata | null;
  onUndo: () => void;
  onRedo: () => void;
  onNewThreatModel: (source: SourceType) => void;
  onQuickSave: () => void;
  onSaveAsCopy: () => void;
  onDownloadYaml: () => void;
  onCommitToGitHub?: () => void;
  onDownloadFolder: () => void;
  onDarkModeToggle: () => void;
  onGitHubSettingsClick?: () => void;
  onGenerateShareLink?: () => void;
  onOpenTutorials?: () => void;
  onCopyToConfluence: () => void;
  onCopyDiagramToClipboard?: () => void;
  onCopyAsYaml?: () => void;
  onCopyAsMarkdown?: () => void;
}

// ── Helper: human-readable relative time ──────────────────────────────────

function formatSaveTime(timestamp: number): string {
  const d = new Date(timestamp);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const savedDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.floor((today.getTime() - savedDate.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays > 0) return `${diffDays} day${diffDays === 1 ? '' : 's'} ago`;
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function statusLabel(status: SaveStatus, lastSavedAt: number): string {
  switch (status) {
    case 'saving':
      return 'Saving…';
    case 'dirty':
      return 'Unsaved changes';
    case 'error':
      return 'Save failed';
    case 'conflict':
      return 'Changed elsewhere';
    default:
      return `Saved ${formatSaveTime(lastSavedAt)}`;
  }
}

export function Navbar({
  isDarkMode,
  canUndo,
  canRedo,
  saveStatus,
  lastSavedAt,
  saveError,
  githubMetadata,
  onUndo,
  onRedo,
  onNewThreatModel,
  onQuickSave,
  onSaveAsCopy,
  onDownloadYaml,
  onCommitToGitHub,
  onDownloadFolder,
  onCopyToConfluence,
  onCopyDiagramToClipboard,
  onCopyAsYaml,
  onCopyAsMarkdown,
  onDarkModeToggle,
  onGitHubSettingsClick,
  onGenerateShareLink,
  onOpenTutorials,
}: NavbarProps): React.JSX.Element {
  const label = statusLabel(saveStatus, lastSavedAt);
  const problem = saveStatus === 'error' || saveStatus === 'conflict';
  const dot = saveStatus !== 'saved' && (
    <span className="navbar-indicator-dirty" title={saveError ?? label}>●</span>
  );
  const meta = githubMetadata;
  const indicatorContent = meta ? (
    <a
      className="navbar-save-indicator navbar-save-indicator--github"
      href={`https://${meta.domain}/${meta.owner}/${meta.repository}/blob/${encodeURIComponent(meta.branch)}/${meta.path}`}
      target="_blank"
      rel="noopener noreferrer"
      title={`Linked to ${meta.path} on ${meta.domain}\n${saveError ?? label}`}
    >
      <FolderGit2 size={14} />
      <span className="navbar-indicator-name">{meta.owner}/{meta.repository}</span>
      <span className="navbar-indicator-saved" role="status">{label}</span>
      {dot}
    </a>
  ) : (
    <span
      className={`navbar-save-indicator navbar-save-indicator--${problem ? 'none' : 'browser'}`}
      title={saveError ?? 'Saved to the FlowState server'}
    >
      <Cloud size={14} />
      <span className="navbar-indicator-saved" role="status">{label}</span>
      {dot}
    </span>
  );
  return (
    <nav className="navbar">
      <div className="navbar-left">
        <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="navbar-logo-link" title="Open repository">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="FlowState TM" className="navbar-logo" style={{ width: 28, height: 28 }} />
          <h1 className="navbar-title">FlowState TM</h1>
        </a>
      </div>

      <div className="navbar-center">
        {indicatorContent}
      </div>

      <div className="navbar-right">
        <button 
          className="navbar-button"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (Cmd/Ctrl+Z)"
          style={{ opacity: canUndo ? 1 : 0.5, cursor: canUndo ? 'pointer' : 'not-allowed' }}
        >
          <Undo2 size={20} />
        </button>
        
        <button 
          className="navbar-button"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (Cmd/Ctrl+Shift+Z)"
          style={{ opacity: canRedo ? 1 : 0.5, cursor: canRedo ? 'pointer' : 'not-allowed' }}
        >
          <Redo2 size={20} />
        </button>

        <NavbarDropdown
          trigger={<Plus size={20} />}
          title="New threat model"
          items={[
            {
              label: 'New Threat Model',
              icon: <Wand2 size={16} />,
              onClick: () => onNewThreatModel('empty'),
            },
            {
              label: 'Load from Template',
              icon: <BookDashed size={16} />,
              onClick: () => onNewThreatModel('templates'),
            },
            {
              label: 'Import YAML File...',
              icon: <Upload size={16} />,
              onClick: () => onNewThreatModel('upload'),
            },
            {
              label: 'Open Saved Model...',
              icon: <FolderOpen size={16} />,
              onClick: () => onNewThreatModel('saved'),
            },
            {
              label: 'Load from GitHub',
              icon: <GitBranch size={16} />,
              onClick: () => onNewThreatModel('github'),
            },
          ]}
        />
              
        <NavbarDropdown
          trigger={<Save size={20} />}
          title="Save threat model"
          items={[
            {
              label: 'Save Now',
              icon: <Save size={16} />,
              onClick: onQuickSave,
              shortcut: navigator.userAgent.includes('Mac') ? '⌘S' : 'Ctrl+S',
            },
            {
              label: 'Save as Copy...',
              icon: <CopyPlus size={16} />,
              onClick: onSaveAsCopy,
            },
            {
              label: 'Download YAML',
              icon: <FileText size={16} />,
              onClick: onDownloadYaml,
            },
            {
              label: 'Download ZIP Folder',
              icon: <Download size={16} />,
              onClick: onDownloadFolder,
            },
            ...(onCommitToGitHub ? [{
              label: 'Commit to GitHub',
              icon: <GitBranch size={16} />,
              onClick: onCommitToGitHub,
            }] : []),
          ]}
        />

        <NavbarDropdown
          trigger={<Copy size={20} />}
          title="Copy to Clipboard"
          items={[
            ...(onCopyDiagramToClipboard ? [{
              label: 'Copy DFD as Image',
              icon: <Image size={16} />,
              onClick: onCopyDiagramToClipboard,
            }] : []),
            ...(onCopyAsYaml ? [{
              label: 'Copy as YAML',
              icon: <Code2 size={16} />,
              onClick: onCopyAsYaml,
            }] : []),
            ...(onCopyAsMarkdown ? [{
              label: 'Copy as Markdown',
              icon: <FileText size={16} />,
              onClick: onCopyAsMarkdown,
            }] : []),
            {
              label: 'Copy as Confluence Markup',
              icon: <FileText size={16} />,
              onClick: onCopyToConfluence,
            },
            ...(onGenerateShareLink ? [{
              label: 'Copy Shareable Link',
              icon: <Link size={16} />,
              onClick: onGenerateShareLink,
            }] : []),
          ]}
        />

        <NavbarDropdown
          trigger={<Settings size={20} />}
          title="Settings"
          items={[
            {
              label: 'Help & Tutorials',
              icon: <HelpCircle size={16} />,
              onClick: () => onOpenTutorials?.(),
            },
            {
              label: 'Report an Issue',
              icon: <Bug size={16} />,
              onClick: () => window.open(`${REPO_URL}/issues/new?template=bug_report.yml`, '_blank', 'noopener,noreferrer'),
            },
            {
              label: 'Request a Feature',
              icon: <Lightbulb size={16} />,
              onClick: () => window.open(`${REPO_URL}/issues/new?template=feature_request.yml`, '_blank', 'noopener,noreferrer'),
            },
            {
              label: isDarkMode ? 'Light Mode' : 'Dark Mode',
              icon: isDarkMode ? <Sun size={16} /> : <Moon size={16} />,
              onClick: onDarkModeToggle,
            },
            ...(onGitHubSettingsClick ? [{
              label: 'GitHub Settings',
              icon: <GitBranch size={16} />,
              onClick: onGitHubSettingsClick,
            }] : []),
          ]}
        />
      </div>
    </nav>
  );
}
