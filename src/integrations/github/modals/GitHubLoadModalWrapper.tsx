import React from 'react';
import { GitHubLoadModal } from './GitHubLoadModal';
import type { GitHubAction, GitHubMetadata } from '@shared/github/types';
import type { GitHubDomain } from '@shared/github/domains';
import type { GitHubApiClient } from '../githubApi';
import { errorMessage } from '../../../api/http';

export interface GitHubLoadModalWrapperProps {
  domain: GitHubDomain;
  onFileSelect: (content: string, metadata: GitHubMetadata) => void;
  onBack: () => void;
  onError: (error: string) => void;
  requirePat: (action: GitHubAction) => Promise<GitHubApiClient | null>;
}

/** Makes sure a token is stored for the domain (prompting if not), then shows the file browser. */
export function GitHubLoadModalWrapper({ domain, onFileSelect, onBack, onError, requirePat }: GitHubLoadModalWrapperProps) {
  const [client, setClient] = React.useState<GitHubApiClient | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    requirePat('load')
      .then((c) => {
        if (cancelled) return;
        if (c) setClient(c);
        else onBack();
      })
      .catch((err) => {
        if (cancelled) return;
        onError(`GitHub authentication failed: ${errorMessage(err)}`);
        onBack();
      });
    return () => {
      cancelled = true;
    };
  }, [domain, requirePat, onBack, onError]);

  if (!client) {
    return (
      <div className="modal-overlay" style={{ zIndex: 9999 }}>
        <div className="modal-content" role="status">Connecting to GitHub…</div>
      </div>
    );
  }

  return <GitHubLoadModal isOpen client={client} onFileSelect={onFileSelect} onClose={onBack} onError={onError} />;
}
