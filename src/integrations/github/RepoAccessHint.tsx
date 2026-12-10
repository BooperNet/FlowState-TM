import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { getGitHubAppInfo, onGitHubConnectEvent } from './githubApi';
import './RepoAccessHint.css';

/**
 * "Missing a repository?" link to the GitHub App's install page. When the
 * user changes the App's repositories there, GitHub's setup redirect reports
 * back and `onAccessChanged` runs so the list can reload.
 */
export function RepoAccessHint({ onAccessChanged }: { onAccessChanged: () => void }): React.JSX.Element | null {
  const [installUrl, setInstallUrl] = useState<string | null>(null);
  const callback = useRef(onAccessChanged);
  useEffect(() => {
    callback.current = onAccessChanged;
  }, [onAccessChanged]);

  useEffect(() => {
    getGitHubAppInfo().then((info) => setInstallUrl(info.installUrl), () => {});
    return onGitHubConnectEvent((status) => {
      if (status === 'installed' || status === 'connected') callback.current();
    });
  }, []);

  if (!installUrl) return null;
  return (
    <div className="repo-access-hint">
      Missing a repository?{' '}
      <a href={installUrl} target="_blank" rel="noopener noreferrer">
        Choose which repositories FlowState can access <ExternalLink size={12} />
      </a>
    </div>
  );
}
