import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Trash2, AlertCircle, Loader2, RefreshCw, Plug } from 'lucide-react';
import type { GitHubMetadata } from '@shared/github/types';
import type { GitHubAppInfo, GitHubCredentialInfo } from '@shared/api';
import { GITHUB_DOMAINS, pullRequestUrl, type GitHubDomain } from '@shared/github/domains';
import { deleteCredential, getGitHubAppInfo, listCredentials, onGitHubConnectEvent, openGitHubConnect } from '../githubApi';
import { errorMessage } from '../../../api/http';
import './GitHubSettingsModal.css';

interface GitHubSettingsModalProps {
  domain: GitHubDomain;
  onDomainChange: (domain: GitHubDomain) => void;
  githubMetadata?: GitHubMetadata | null;
  onClose: () => void;
  /** GitHub was connected or disconnected on the server. */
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
  const [app, setApp] = useState<GitHubAppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setCredentials(await listCredentials());
    } catch (err) {
      setError(errorMessage(err, 'Could not load the GitHub connection'));
      setCredentials([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
    getGitHubAppInfo().then(setApp, () => setApp({ configured: false, installUrl: null }));
  }, [refresh]);

  useEffect(
    () =>
      onGitHubConnectEvent((status) => {
        setIsConnecting(false);
        if (status === 'connected') {
          setError(null);
          onCredentialsChanged?.();
          void refresh();
        } else if (status !== 'installed') {
          setError(status === 'denied' ? 'GitHub access was not granted.' : 'Could not connect GitHub. Try again.');
        }
      }),
    [refresh, onCredentialsChanged],
  );

  const credential = credentials?.find((c) => c.domain === domain) ?? null;

  const handleConnect = () => {
    setError(null);
    setIsConnecting(true);
    openGitHubConnect(domain);
  };

  const handleDisconnect = async () => {
    try {
      await deleteCredential(domain);
      onCredentialsChanged?.();
      await refresh();
    } catch (err) {
      setError(errorMessage(err, 'Failed to disconnect GitHub'));
    }
  };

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

        {/* Connection */}
        <div className="settings-section">
          <h3>GitHub Connection</h3>
          {credentials === null || app === null ? (
            <div className="pat-status">
              <Loader2 size={16} className="spinner" />
            </div>
          ) : !app.configured ? (
            <div className="pat-status">
              <span className="pat-status-badge pat-not-stored">Not available</span>
              <p className="pat-hint">No GitHub App is configured on this FlowState server.</p>
            </div>
          ) : credential ? (
            <div className="pat-status">
              <div className="pat-status-info">
                <span className="pat-status-badge pat-stored">
                  Connected to {credential.domain} as @{credential.login}
                </span>
              </div>
              <p className="pat-hint">
                Since {new Date(credential.createdAt).toLocaleString()}. FlowState acts as you through its GitHub
                App, only on repositories where the App is installed. Tokens stay on the server.
              </p>
              <button className="button button-danger clear-pat-btn" onClick={handleDisconnect}>
                <Trash2 size={16} />
                Disconnect
              </button>
            </div>
          ) : (
            <div className="pat-status">
              <span className="pat-status-badge pat-not-stored">Not connected</span>
              <p className="pat-hint">You'll be asked to connect the first time you use GitHub.</p>
              <button className="button button-secondary" onClick={handleConnect}>
                {isConnecting ? <Loader2 size={16} className="spinner" /> : <Plug size={16} />}
                {isConnecting ? 'Waiting for GitHub…' : 'Connect GitHub'}
              </button>
            </div>
          )}
          {error && (
            <div className="pat-error">
              <AlertCircle size={14} />
              <span>{error}</span>
            </div>
          )}
          {app?.installUrl && (
            <a href={app.installUrl} target="_blank" rel="noopener noreferrer" className="pat-guide-link">
              Choose which repositories FlowState can access <ExternalLink size={12} />
            </a>
          )}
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
              {githubMetadata.pullRequest && (
                <div className="metadata-row">
                  <span className="metadata-label">Pull request:</span>
                  <span className="metadata-value">
                    <a
                      href={pullRequestUrl(githubMetadata.domain, githubMetadata.owner, githubMetadata.repository, githubMetadata.pullRequest)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      #{githubMetadata.pullRequest} <ExternalLink size={12} />
                    </a>
                  </span>
                </div>
              )}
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
