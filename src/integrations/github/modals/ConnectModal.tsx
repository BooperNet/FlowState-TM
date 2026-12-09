import React, { useEffect, useState } from 'react';
import { AlertCircle, ExternalLink, Loader2, Plug } from 'lucide-react';
import { ACTION_DESCRIPTIONS, type GitHubAction, type GitHubDomain } from '@shared/github/types';
import { GITHUB_DOMAINS } from '@shared/github/domains';
import type { GitHubAppInfo } from '@shared/api';
import { getGitHubAppInfo } from '../githubApi';
import './ConnectModal.css';

interface ConnectModalProps {
  action: GitHubAction;
  domain: GitHubDomain;
  onConnect: () => void;
  onCancel: () => void;
  onChangeDomain?: (domain: GitHubDomain) => void;
  /** Waiting for the GitHub tab to report back. */
  isConnecting?: boolean;
  error?: string;
}

/** Asks the user to connect GitHub (GitHub App authorization) before an action. */
export const ConnectModal: React.FC<ConnectModalProps> = ({
  action,
  domain,
  onConnect,
  onCancel,
  onChangeDomain,
  isConnecting = false,
  error,
}) => {
  const [app, setApp] = useState<GitHubAppInfo | null>(null);

  useEffect(() => {
    getGitHubAppInfo().then(setApp, () => setApp({ configured: false, installUrl: null }));
  }, []);

  const unavailable = app !== null && !app.configured;

  return (
    <div className="modal-overlay">
      <div className="modal-content connect-modal">
        <h2>Connect GitHub</h2>

        <p className="action-description">
          Action: <strong>{ACTION_DESCRIPTIONS[action]}</strong>
        </p>

        {onChangeDomain && GITHUB_DOMAINS.length > 1 && (
          <div className="form-group">
            <label htmlFor="github-domain">GitHub Instance</label>
            <select
              id="github-domain"
              value={domain}
              onChange={(e) => onChangeDomain(e.target.value as GitHubDomain)}
              disabled={isConnecting}
            >
              {GITHUB_DOMAINS.map((config) => (
                <option key={config.domain} value={config.domain}>
                  {config.displayName}
                  {config.isEnterprise ? ' (Enterprise)' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {unavailable ? (
          <p>GitHub isn't set up on this FlowState server yet: no GitHub App is configured.</p>
        ) : (
          <>
            <p>
              FlowState works on GitHub as you, through the FlowState GitHub App. It can only reach repositories
              where the App is installed, and only to read and commit files and read issues. Tokens stay on the
              server and expire on their own.
            </p>
            {app?.installUrl && (
              <p>
                <a href={app.installUrl} target="_blank" rel="noopener noreferrer">
                  Choose which repositories FlowState can access <ExternalLink size={12} />
                </a>
              </p>
            )}
          </>
        )}

        {isConnecting && (
          <div className="connect-waiting">
            <Loader2 size={16} className="spinner" />
            Waiting for GitHub. Finish in the new tab, then come back.
          </div>
        )}

        {error && (
          <div className="connect-error">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="button button-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="button button-primary" onClick={onConnect} disabled={!app || unavailable}>
            <Plug size={16} />
            {isConnecting ? 'Open GitHub again' : 'Connect GitHub'}
          </button>
        </div>
      </div>
    </div>
  );
};
