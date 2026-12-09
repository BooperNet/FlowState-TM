import React, { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { ConnectModal } from './modals/ConnectModal';
import { useGitHubIntegration } from './hooks/useGitHubIntegration';
import type { GitHubMetadata } from '@shared/github/types';
import { useModelActions } from '../../hooks/useModelActions';
import { ApiError, errorMessage } from '../../api/http';
import { FullPageMessage } from '../../pages/pages';

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/**
 * Deep link `/github/:owner/:repo/:filename?branch=<branch>`: imports
 * `.threat-models/<filename>.yaml` from the repository as a new model and
 * opens it. Asks to connect GitHub first if needed.
 */
export default function GitHubFileLoader(): React.JSX.Element {
  const { owner = '', repo = '', filename = '' } = useParams<{ owner: string; repo: string; filename: string }>();
  const [searchParams] = useSearchParams();
  const branchParam = searchParams.get('branch') || undefined;
  const { createAndOpen } = useModelActions();
  const github = useGitHubIntegration();
  const { requireConnection } = github;
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const valid = NAME_RE.test(owner) && NAME_RE.test(repo) && /^[^/\\]{1,200}$/.test(filename) && filename !== '..';

  useEffect(() => {
    if (!valid || started.current) return;
    started.current = true;
    (async () => {
      const client = await requireConnection('load');
      if (!client) {
        setError('Connect GitHub to open this file.');
        return;
      }
      const path = `.threat-models/${filename}.yaml`;
      try {
        const branch = branchParam ?? (await client.getRepository(owner, repo)).default_branch;
        const { content, sha } = await client.getFileContent(owner, repo, path, branch);
        const metadata: GitHubMetadata = { domain: client.getDomain(), owner, repository: repo, branch, path, sha, loadedAt: Date.now() };
        if (!(await createAndOpen(content, metadata, { replace: true }))) setError(`${path} is not a valid threat model.`);
      } catch (err) {
        setError(
          err instanceof ApiError && err.status === 404
            ? `File not found: ${path} in ${owner}/${repo}${branchParam ? ` (branch: ${branchParam})` : ''}`
            : `Failed to load ${path}: ${errorMessage(err)}`,
        );
      }
    })();
  }, [valid, owner, repo, filename, branchParam, requireConnection, createAndOpen]);

  if (!valid) return <FullPageMessage error>Invalid GitHub link.</FullPageMessage>;
  if (error) return <FullPageMessage error>{error}</FullPageMessage>;

  return (
    <>
      <FullPageMessage>Loading {owner}/{repo} from GitHub…</FullPageMessage>
      {github.isConnectModalOpen && github.connectAction && (
        <ConnectModal
          action={github.connectAction}
          domain={github.domain}
          onConnect={github.startConnect}
          onCancel={github.closeConnectModal}
          onChangeDomain={github.setDomain}
          isConnecting={github.isConnecting}
          error={github.connectError || undefined}
        />
      )}
    </>
  );
}
