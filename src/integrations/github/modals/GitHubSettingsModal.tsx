import React, { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, ExternalLink, Trash2, AlertCircle, Save, Loader2, RefreshCw } from 'lucide-react';
import type { GitHubMetadata } from '@shared/github/types';
import type { GitHubCredentialInfo } from '@shared/api';
import { GITHUB_DOMAINS, type GitHubDomain } from '@shared/github/domains';
import { deleteCredential, listCredentials, storeCredential } from '../githubApi';
import { errorMessage } from '../../../api/http';
import './GitHubSettingsModal.css';

interface GitHubSettingsModalProps {
  domain: GitHubDomain;
  onDomainChange: (domain: GitHubDomain) => void;
  githubMetadata?: GitHubMetadata | null;
  onClose: () => void;
  /** A token was added or removed on the server. */
  onCredentialsChanged?: () => void;
  onSync?: () => void;
}

export const GitHubSettingsModal: React.FC<GitHubSettingsModalProps> = ({
  domain,
  onDomainChange,
  githubMetadata,
  onSync,
  onClose,
  onCredentialsChanged,
}) => {
  const [credentials, setCredentials] = useState<GitHubCredentialInfo[] | null>(null);
  const [showAddPat, setShowAddPat] = useState(false);
  const [newPat, setNewPat] = useState('');
  const [showNewPat, setShowNewPat] = useState(false);
  const [patError, setPatError] = useState<string | null>(null);
  const [isValidating, setIsValidating] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setCredentials(await listCredentials());
    } catch (err) {
      setPatError(errorMessage(err, 'Could not load stored tokens'));
      setCredentials([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const credential = credentials?.find((c) => c.domain === domain) ?? null;

  const handleClearPat = async () => {
    try {
      await deleteCredential(domain);
      onCredentialsChanged?.();
      await refresh();
    } catch (err) {
      setPatError(errorMessage(err, 'Failed to remove token'));
    }
  };

  const handleSavePat = async () => {
    if (!newPat.trim()) {
      setPatError('Please enter a token');
      return;
    }
    setPatError(null);
    setIsValidating(true);
    try {
      await storeCredential(domain, { token: newPat.trim(), action: 'load' });
      onCredentialsChanged?.();
      await refresh();
      setNewPat('');
      setShowAddPat(false);
    } catch (err) {
      setPatError(errorMessage(err, 'Invalid token or insufficient permissions'));
    } finally {
      setIsValidating(false);
    }
  };

  const handleCancelAddPat = () => {
    setShowAddPat(false);
    setNewPat('');
    setPatError(null);
    setShowNewPat(false);
  };

  const patGuideUrl =
    domain === 'github.com'
      ? 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/creating-a-personal-access-token'
      : 'https://docs.github.com/en/enterprise-server@latest/authentication/keeping-your-account-and-data-secure/creating-a-personal-access-token';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content github-settings-modal" onClick={(e) => e.stopPropagation()}>
        <h2>GitHub Settings</h2>

        {/* Domain Selection */}
        <div className="settings-section">
          <h3>GitHub Instance</h3>
          <p className="settings-description">
            Select which GitHub instance to use for loading and committing threat models.
          </p>
          <div className="domain-selector">
            {GITHUB_DOMAINS.map((config) => (
              <label key={config.domain} className="domain-option">
                <input
                  type="radio"
                  name="github-domain"
                  value={config.domain}
                  checked={domain === config.domain}
                  onChange={() => onDomainChange(config.domain)}
                />
                <span className="domain-label">
                  <strong>{config.domain}</strong>
                  <span className="domain-sublabel">
                    {config.isEnterprise ? 'GitHub Enterprise' : 'Public GitHub'}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>

        {/* PAT Section */}
        <div className="settings-section">
          <h3>Personal Access Token</h3>
          {credentials === null ? (
            <div className="pat-status">
              <Loader2 size={16} className="spinner" />
            </div>
          ) : credential ? (
            <div className="pat-status">
              <div className="pat-status-info">
                <span className="pat-status-badge pat-stored">
                  Token stored for {credential.domain} (@{credential.login})
                </span>
              </div>
              <p className="pat-hint">
                Added {new Date(credential.createdAt).toLocaleString()}. Stored encrypted on the server and never
                sent back to the browser.
              </p>
              <button className="button button-danger clear-pat-btn" onClick={handleClearPat}>
                <Trash2 size={16} />
                Remove stored token
              </button>
            </div>
          ) : !showAddPat ? (
            <div className="pat-status">
              <span className="pat-status-badge pat-not-stored">No token stored</span>
              <p className="pat-hint">You'll be prompted for a token the first time you use GitHub.</p>
              {patError && (
                <div className="pat-error">
                  <AlertCircle size={14} />
                  <span>{patError}</span>
                </div>
              )}
              <button className="button button-secondary" onClick={() => setShowAddPat(true)}>
                Add Token
              </button>
            </div>
          ) : (
            <div className="pat-input-form">
              <div className="pat-input-group">
                <label htmlFor="pat-input" className="pat-input-label">
                  Enter Personal Access Token for {domain}
                </label>
                <div className="pat-input-wrapper">
                  <input
                    id="pat-input"
                    type={showNewPat ? 'text' : 'password'}
                    className="pat-input"
                    value={newPat}
                    onChange={(e) => setNewPat(e.target.value)}
                    placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                    disabled={isValidating}
                    autoComplete="off"
                  />
                  <button
                    className="toggle-visibility-btn pat-input-toggle"
                    onClick={() => setShowNewPat(!showNewPat)}
                    type="button"
                    aria-label={showNewPat ? 'Hide token' : 'Show token'}
                  >
                    {showNewPat ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {patError && (
                <div className="pat-error">
                  <AlertCircle size={14} />
                  <span>{patError}</span>
                </div>
              )}

              <div className="pat-input-actions">
                <button className="button button-primary" onClick={handleSavePat} disabled={isValidating || !newPat.trim()}>
                  {isValidating ? (
                    <>
                      <Loader2 size={16} className="spinner" />
                      Validating...
                    </>
                  ) : (
                    <>
                      <Save size={16} />
                      Save Token
                    </>
                  )}
                </button>
                <button className="button button-secondary" onClick={handleCancelAddPat} disabled={isValidating}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          <a
            href={patGuideUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="pat-guide-link"
          >
            Learn how to create a Personal Access Token <ExternalLink size={12} />
          </a>
        </div>

        {/* Current File Metadata */}
        {githubMetadata && (
          <div className="settings-section">
            <h3>Current File</h3>
            <div className="metadata-display">
              <div className="metadata-row">
                <span className="metadata-label">Domain:</span>
                <span className="metadata-value">{githubMetadata.domain}</span>
              </div>
              <div className="metadata-row">
                <span className="metadata-label">Repository:</span>
                <span className="metadata-value">
                  {githubMetadata.owner}/{githubMetadata.repository}
                </span>
              </div>
              <div className="metadata-row">
                <span className="metadata-label">Branch:</span>
                <span className="metadata-value">{githubMetadata.branch}</span>
              </div>
              <div className="metadata-row">
                <span className="metadata-label">Path:</span>
                <span className="metadata-value">{githubMetadata.path}</span>
              </div>
              <div className="metadata-row">
                <span className="metadata-label">Loaded at:</span>
                <span className="metadata-value">
                  {new Date(githubMetadata.loadedAt).toLocaleString()}
                </span>
              </div>

            {onSync && (
              <button className="button button-secondary sync-button" onClick={onSync}>
                <RefreshCw size={16} />
                Sync with Repository
              </button>
            )}

            </div>
            <div className="metadata-warning">
              <AlertCircle size={14} />
              <span>
                Changes to domain settings won't affect the current file's
                connection. They apply to new GitHub operations.
              </span>
            </div>
          </div>
        )}

        {/* Close Button */}
        <div className="modal-actions">
          <button className="button button-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
