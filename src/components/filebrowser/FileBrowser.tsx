import React, { useState, useEffect, useCallback } from 'react';
import { ArrowLeft, Trash2, Edit2, Copy, GitBranch } from 'lucide-react';
import type { ModelSummary } from '@shared/api';
import { SettingsDropdown } from './SettingsDropdown';
import { loadTemplateByPath, getAvailableTemplates } from '../../utils/templateLoader';
import { deleteModel, duplicateModel, listModels, renameModel } from '../../api/models';
import { errorMessage } from '../../api/http';
import './FileBrowser.css';

/** Where a new or opened model comes from. */
export type SourceType = 'empty' | 'templates' | 'upload' | 'saved' | 'github';

interface FileBrowserProps {
  source: Exclude<SourceType, 'empty' | 'upload' | 'github'>;
  currentModelId: string;
  /** A template was picked: create a model from its YAML. */
  onTemplateSelect: (content: string) => void | Promise<void>;
  /** A saved model was picked: open it. */
  onModelSelect: (id: string) => void;
  onBack: () => void;
  isDarkMode: boolean;
  onDarkModeChange: (isDarkMode: boolean) => void;
  onGenerateShareLink?: () => void;
}

interface TemplateFile {
  name: string;
  path: string;
  description?: string;
}

const TITLES: Record<FileBrowserProps['source'], string> = {
  templates: 'Templates',
  saved: 'Saved models',
};

export const FileBrowser: React.FC<FileBrowserProps> = ({
  source,
  currentModelId,
  onTemplateSelect,
  onModelSelect,
  onBack,
  isDarkMode,
  onDarkModeChange,
  onGenerateShareLink,
}) => {
  const [templates, setTemplates] = useState<TemplateFile[]>([]);
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  const refreshModels = useCallback(async () => setModels(await listModels()), []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (source === 'templates' ? getAvailableTemplates().then((t) => !cancelled && setTemplates(t)) : refreshModels())
      .catch((err) => !cancelled && setError(errorMessage(err, `Failed to load ${TITLES[source].toLowerCase()}`)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [source, refreshModels]);

  const run = async (action: () => Promise<unknown>, failure: string) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, failure));
    }
  };

  const handleTemplateSelect = (template: TemplateFile) =>
    run(async () => {
      setLoading(true);
      try {
        await onTemplateSelect(await loadTemplateByPath(template.path));
      } finally {
        setLoading(false);
      }
    }, 'Failed to load template');

  const handleDelete = (model: ModelSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    if (model.id === currentModelId) {
      setError('This model is open in the editor. Open another model before deleting it.');
      return;
    }
    if (!confirm(`Delete "${model.name}"? This cannot be undone.`)) return;
    void run(async () => {
      await deleteModel(model.id);
      setModels((prev) => prev.filter((m) => m.id !== model.id));
    }, 'Failed to delete model');
  };

  const handleRenameSave = (id: string) => {
    const name = editingName.trim();
    setEditingId(null);
    if (!name || name === models.find((m) => m.id === id)?.name) return;
    void run(async () => {
      await renameModel(id, name);
      await refreshModels();
    }, 'Failed to rename model');
  };

  const handleDuplicate = (model: ModelSummary, e: React.MouseEvent) => {
    e.stopPropagation();
    void run(async () => {
      await duplicateModel(model.id);
      await refreshModels();
    }, 'Failed to duplicate model');
  };

  const renderTemplates = () =>
    templates.length === 0 ? (
      <div className="empty-state">
        <p>No templates found</p>
      </div>
    ) : (
      templates.map((template) => (
        <div key={template.path} className="file-item-container">
          <button className="file-item" onClick={() => handleTemplateSelect(template)} disabled={loading}>
            <span className="file-icon">📄</span>
            <div className="file-details">
              <span className="file-name">{template.name}</span>
              {template.description && <span className="file-description">{template.description}</span>}
            </div>
          </button>
        </div>
      ))
    );

  const renderModels = () =>
    models.length === 0 ? (
      <div className="empty-state">
        <p>No saved threat models yet</p>
      </div>
    ) : (
      models.map((model) => (
        <div key={model.id} className="file-item-container">
          <button className="file-item" onClick={() => onModelSelect(model.id)} disabled={loading}>
            <span className="file-icon">{model.github ? <GitBranch size={20} /> : '💾'}</span>
            <div className="file-details">
              {editingId === model.id ? (
                <input
                  type="text"
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onBlur={() => handleRenameSave(model.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleRenameSave(model.id);
                    else if (e.key === 'Escape') setEditingId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="rename-input"
                  aria-label="Model name"
                  autoFocus
                />
              ) : (
                <span className="file-name">
                  {model.name}
                  {model.id === currentModelId && ' (open)'}
                </span>
              )}
              <span className="file-description">
                Saved {new Date(model.updatedAt).toLocaleString()}
                {model.github && ` · ${model.github.owner}/${model.github.repository}/${model.github.path}`}
              </span>
            </div>
          </button>
          <div className="file-actions">
            <button
              className="action-button"
              onClick={(e) => {
                e.stopPropagation();
                setEditingId(model.id);
                setEditingName(model.name);
              }}
              title="Rename"
            >
              <Edit2 size={16} />
            </button>
            <button className="action-button" onClick={(e) => handleDuplicate(model, e)} title="Duplicate">
              <Copy size={16} />
            </button>
            <button className="action-button delete-button" onClick={(e) => handleDelete(model, e)} title="Delete">
              <Trash2 size={16} />
            </button>
          </div>
        </div>
      ))
    );

  return (
    <div className="file-browser">
      <nav className="navbar">
        <div className="navbar-left">
          <button className="navbar-button back-button" onClick={onBack} title="Back to the editor">
            <ArrowLeft size={20} />
          </button>
          <span className="navbar-title">{TITLES[source]}</span>
        </div>
        <div className="navbar-right">
          <SettingsDropdown isDarkMode={isDarkMode} onDarkModeChange={onDarkModeChange} onGenerateShareLink={onGenerateShareLink} />
        </div>
      </nav>
      <div className="file-browser-content">
        <div className="file-list">
          <h2>{TITLES[source]}</h2>
          {error && <div className="error-message">{error}</div>}
          {loading ? <div className="loading">Loading…</div> : source === 'templates' ? renderTemplates() : renderModels()}
        </div>
      </div>
    </div>
  );
};
