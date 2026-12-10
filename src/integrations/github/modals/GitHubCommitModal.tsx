import React, { useState, useEffect } from 'react';
import { GitBranch, GitPullRequest, AlertTriangle, X, XCircle, FileText, MessageSquare, Image, FileCode, FilePlusCorner, ExternalLink, CheckCircle2 } from 'lucide-react';
import type { GitHubMetadata, GitHubDomain, CommitExtraFilesOptions } from '@shared/github/types';
import type { CommitHandler } from '../hooks/useGitHubOperations';
import type { GitHubApiClient } from '../githubApi';
import { pullRequestUrl } from '@shared/github/domains';
import { RepositoryBranchSelector } from '../RepositoryBranchSelector';
import './GitHubCommitModal.css';

export interface GitHubCommitModalProps {
  isOpen: boolean;
  metadata: GitHubMetadata | null;
  threatModelName: string;
  domain: GitHubDomain;
  getApiClient: () => Promise<GitHubApiClient | null>;
  onClose: () => void;
  onCommit: CommitHandler;
}

export function GitHubCommitModal({
  isOpen,
  metadata,
  threatModelName,
  getApiClient,
  onClose,
  onCommit,
}: GitHubCommitModalProps): React.JSX.Element | null {
  const [commitSummary, setCommitSummary] = useState('');
  const [commitDescription, setCommitDescription] = useState('');
  
  // Editable fields
  const [owner, setOwner] = useState('');
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('');
  const [filename, setFilename] = useState('');
  
  // For initializing the selector component
  const [initialRepos, setInitialRepos] = useState<Array<{name: string; owner: string; full_name: string}>>([]);
  const [initialBranches, setInitialBranches] = useState<Array<{name: string; protected: boolean}>>([]);
  const [apiClient, setApiClient] = useState<GitHubApiClient | null>(null);
  
  const [includeDiagramImage, setIncludeDiagramImage] = useState(false);
  const [includeMarkdownFile, setIncludeMarkdownFile] = useState(false);
  
  const [isEditMode, setIsEditMode] = useState(!metadata);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [currentSha, setCurrentSha] = useState<string | undefined>();
  const [fileExistsAtNewLocation, setFileExistsAtNewLocation] = useState(false);
  const [newLocationSha, setNewLocationSha] = useState<string | undefined>();
  const [isCommitting, setIsCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasCheckedConflicts, setHasCheckedConflicts] = useState(false);

  // Pull request mode: commit to a new branch made from `branch`, then open a PR into it.
  const [openPullRequest, setOpenPullRequest] = useState(false);
  const [prBranch, setPrBranch] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [createdPr, setCreatedPr] = useState<{ number: number; url: string } | null>(null);

  // Initialize fields from metadata or defaults
  useEffect(() => {
    if (isOpen) {
      // Reset conflict check state when modal opens
      setHasCheckedConflicts(false);
      setConflictDetected(false);
      setCurrentSha(undefined);
      setFileExistsAtNewLocation(false);
      setNewLocationSha(undefined);
      setError(null);
      setOpenPullRequest(false);
      setPrBranch('');
      setPrDraft(false);
      setCreatedPr(null);
      
      if (metadata) {
        setOwner(metadata.owner);
        setRepository(metadata.repository);
        setBranch(metadata.branch);
        // Extract path relative to .threat-models/ (preserving subfolders) and strip extension
        const relativePath = metadata.path.startsWith('.threat-models/')
          ? metadata.path.slice('.threat-models/'.length)
          : metadata.path.split('/').pop() || '';
        setFilename(relativePath.replace(/\.(yaml|yml)$/i, ''));
        
        // Pre-populate initial values for selector
        setInitialRepos([{
          name: metadata.repository,
          owner: metadata.owner,
          full_name: `${metadata.owner}/${metadata.repository}`
        }]);
        
        setInitialBranches([{
          name: metadata.branch,
          protected: false
        }]);
      } else {
        // Set defaults for new commit
        setOwner('');
        setRepository('');
        setBranch('');
        setFilename(threatModelName.toLowerCase().replace(/\s+/g, '-'));
        setInitialRepos([]);
        setInitialBranches([]);
      }
      
      // Load API client
      getApiClient().then(client => setApiClient(client));
    }
  }, [isOpen, metadata, threatModelName, getApiClient]);

  // Set default commit message
  useEffect(() => {
    if (isOpen && !commitSummary) {
      if (metadata) {
        setCommitSummary(`Update threat model: ${threatModelName}`);
      } else {
        setCommitSummary(`Add threat model: ${threatModelName}`);
      }
    }
  }, [isOpen, metadata, threatModelName, commitSummary]);

  const handleTogglePullRequest = (on: boolean) => {
    setOpenPullRequest(on);
    if (on && !prBranch) setPrBranch(defaultPrBranch(filename));
  };

  // Enter edit mode
  const handleEnterEditMode = () => {
    setIsEditMode(true);
  };

  // Check for conflicts when modal opens and metadata exists
  useEffect(() => {
    if (!isOpen || !metadata || hasCheckedConflicts) {
      return;
    }

    // Only check if we're NOT in edit mode
    // In edit mode, user might be changing destination, so conflict check doesn't apply
    if (isEditMode) {
      return;
    }

    const checkForConflicts = async () => {
      try {
        const apiClient = await getApiClient();
        if (!apiClient) {
          setError('GitHub authentication required');
          setHasCheckedConflicts(true);
          return;
        }

        const fileSha = await apiClient.getFileSha(
          metadata.owner,
          metadata.repository,
          metadata.path,
          metadata.branch
        );

        if (fileSha && fileSha !== metadata.sha) {
          setConflictDetected(true);
          setCurrentSha(fileSha);
        } else {
          setConflictDetected(false);
          setCurrentSha(metadata.sha);
        }
        setHasCheckedConflicts(true);
      } catch (err) {
        console.error('Failed to check for conflicts:', err);
        // If file doesn't exist, that's okay for new files
        setConflictDetected(false);
        setCurrentSha(undefined);
        setHasCheckedConflicts(true);
      }
    };

    checkForConflicts();
  }, [isOpen, metadata, hasCheckedConflicts, isEditMode, getApiClient]);

  // Check if file exists at new location when user changes filename/repo/branch
  useEffect(() => {
    if (!isOpen || !owner || !repository || !branch || !filename.trim()) {
      setFileExistsAtNewLocation(false);
      setNewLocationSha(undefined);
      return;
    }

    // Don't check if we're still using original metadata values
    if (
      metadata &&
      owner === metadata.owner &&
      repository === metadata.repository &&
      branch === metadata.branch &&
      `${filename.trim()}.yaml` === (metadata.path.startsWith('.threat-models/') ? metadata.path.slice('.threat-models/'.length) : metadata.path.split('/').pop())
    ) {
      setFileExistsAtNewLocation(false);
      setNewLocationSha(undefined);
      return;
    }

    const checkFileExists = async () => {
      try {
        const apiClient = await getApiClient();
        if (!apiClient) {
          return;
        }

        const path = `.threat-models/${filename.trim()}.yaml`;
        const fileSha = await apiClient.getFileSha(owner, repository, path, branch);

        if (fileSha) {
          setFileExistsAtNewLocation(true);
          setNewLocationSha(fileSha);
        } else {
          setFileExistsAtNewLocation(false);
          setNewLocationSha(undefined);
        }
      } catch (err) {
        // File doesn't exist, which is fine
        setFileExistsAtNewLocation(false);
        setNewLocationSha(undefined);
      }
    };

    // Debounce the check slightly to avoid too many API calls while typing
    const timeoutId = setTimeout(checkFileExists, 500);
    return () => clearTimeout(timeoutId);
  }, [isOpen, owner, repository, branch, filename, metadata, getApiClient]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!commitSummary.trim()) {
      setError('Please enter a commit summary');
      return;
    }

    if (!owner || !repository || !branch) {
      setError('Please select owner, repository, and branch');
      return;
    }

    if (!filename.trim()) {
      setError('Please enter a filename');
      return;
    }

    // Prevent path traversal outside .threat-models/
    const normalizedPath = filename.trim().split('/').reduce<string[]>((parts, segment) => {
      if (segment === '..') parts.pop();
      else if (segment && segment !== '.') parts.push(segment);
      return parts;
    }, []).join('/');

    if (!normalizedPath) {
      setError('Invalid filename');
      return;
    }

    const newBranch = prBranch.trim();
    if (openPullRequest) {
      if (!BRANCH_RE.test(newBranch) || newBranch.includes('..') || newBranch.endsWith('/') || newBranch.endsWith('.lock')) {
        setError('Enter a valid name for the new branch (letters, digits, - _ . /)');
        return;
      }
      if (newBranch === branch) {
        setError('The new branch must differ from the base branch');
        return;
      }
    }

    setIsCommitting(true);
    setError(null);

    try {
      const path = `.threat-models/${normalizedPath}.yaml`;
      
      // Determine SHA to use:
      // - If conflict detected, use currentSha (the latest SHA from the repo)
      // - If file exists at new location (changed filename/repo/branch), use that SHA
      // - If metadata exists AND we haven't changed repo/branch/filename, use metadata.sha
      // - Otherwise (new file), don't pass SHA
      let sha: string | undefined;
      if (conflictDetected && currentSha) {
        sha = currentSha;
      } else if (fileExistsAtNewLocation && newLocationSha) {
        sha = newLocationSha;
      } else if (
        metadata && 
        owner === metadata.owner && 
        repository === metadata.repository && 
        branch === metadata.branch &&
        `${filename.trim()}.yaml` === (metadata.path.startsWith('.threat-models/') ? metadata.path.slice('.threat-models/'.length) : metadata.path.split('/').pop())
      ) {
        sha = metadata.sha;
      }
      // else: sha remains undefined for new files
      
      // Combine summary and description with proper formatting
      const fullMessage = commitDescription.trim() 
        ? `${commitSummary.trim()}\n\n${commitDescription.trim()}`
        : commitSummary.trim();
      
      const extraFiles: CommitExtraFilesOptions | undefined = 
        (includeDiagramImage || includeMarkdownFile)
          ? { includeDiagramImage, includeMarkdownFile }
          : undefined;
      
      const outcome = await onCommit(
        owner,
        repository,
        branch,
        path,
        fullMessage,
        sha,
        extraFiles,
        openPullRequest
          ? { branch: newBranch, title: commitSummary.trim(), body: commitDescription.trim(), draft: prDraft }
          : undefined,
      );
      if (outcome.pullRequest) {
        setCreatedPr(outcome.pullRequest);
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to commit changes');
    } finally {
      setIsCommitting(false);
    }
  };

  const handleClose = () => {
    if (!isCommitting) {
      setHasCheckedConflicts(false);
      onClose();
    }
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div className="github-commit-modal-overlay" onClick={handleClose}>
      <div className="github-commit-modal" onClick={(e) => e.stopPropagation()}>
        <div className="github-commit-modal-header">
          <GitBranch size={24} />
          <h2>Commit to GitHub</h2>
          <button
            onClick={handleClose}
            disabled={isCommitting}
            style={{
              marginLeft: 'auto',
              background: 'none',
              border: 'none',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              padding: '0.25rem',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            <X size={20} />
          </button>
        </div>

        {createdPr ? (
          <>
            <div className="github-commit-modal-body">
              <div className="commit-pr-created">
                <CheckCircle2 size={32} />
                <p className="commit-pr-created-title">Pull request #{createdPr.number} opened</p>
                <p>
                  {owner}/{repository}: <code>{prBranch.trim()}</code> into <code>{branch}</code>. Later commits from
                  this model go to <code>{prBranch.trim()}</code> and update the pull request.
                </p>
                <a href={createdPr.url} target="_blank" rel="noopener noreferrer">
                  View pull request on GitHub <ExternalLink size={14} />
                </a>
              </div>
            </div>
            <div className="github-commit-modal-footer">
              <button type="button" className="commit-button" onClick={handleClose}>
                Done
              </button>
            </div>
          </>
        ) : (
        <form onSubmit={handleSubmit}>
          <div className="github-commit-modal-body">
            {/* Destination info - static display or editable */}
            {!isEditMode ? (
              <div className="commit-form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                  <label className="commit-form-label">Destination</label>
                  <button
                    type="button"
                    onClick={handleEnterEditMode}
                    disabled={isCommitting}
                    style={{
                      padding: '0.25rem 0.5rem',
                      fontSize: '0.875rem',
                      background: 'var(--button-background)',
                      color: 'var(--button-text)',
                      border: '1px solid var(--border-color)',
                      borderRadius: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    Edit
                  </button>
                </div>
                <div style={{ 
                  padding: '0.75rem',
                  background: 'var(--bg-secondary)',
                  borderRadius: '4px',
                  fontSize: '0.875rem',
                  color: 'var(--text-primary)'
                }}>
                  <div><strong>Repository:</strong> {owner}/{repository}</div>
                  <div style={{ marginTop: '0.25rem' }}><strong>{openPullRequest ? 'Base branch' : 'Branch'}:</strong> {branch}</div>
                  <div style={{ marginTop: '0.25rem' }}><strong>Path:</strong> /.threat-models/{filename}.yaml</div>
                  {metadata?.pullRequest && !openPullRequest && (
                    <div style={{ marginTop: '0.25rem' }}>
                      <strong>Pull request:</strong>{' '}
                      <a
                        href={pullRequestUrl(metadata.domain, metadata.owner, metadata.repository, metadata.pullRequest)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        #{metadata.pullRequest}
                      </a>{' '}
                      (committing here updates it)
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>
                <RepositoryBranchSelector
                  apiClient={apiClient}
                  selectedOwner={owner}
                  selectedRepo={repository}
                  selectedBranch={branch}
                  onRepoChange={(newOwner, newRepo) => {
                    setOwner(newOwner);
                    setRepository(newRepo);
                    setBranch(''); // Reset branch when repo changes
                  }}
                  onBranchChange={setBranch}
                  disabled={isCommitting}
                  autoSelectDefaultBranch={false}
                  initialRepos={initialRepos}
                  initialBranches={initialBranches}
                />

            {/* Filename input */}
            <div className="github-selector-group">
              <label>
                <FileText size={14} />
                Path / Filename *
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                  .threat-models/
                </span>
                <input
                  type="text"
                  id="filename-input"
                  value={filename}
                  onChange={(e) => setFilename(e.target.value)}
                  placeholder="subfolder/threat-model"
                  disabled={isCommitting}
                  required
                  style={{ flex: 1 }}
                />
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>.yaml</span>
              </div>
            </div>
              </>
            )}

            {/* Conflict warning */}
            {conflictDetected && (
              <div className="commit-warning">
                <AlertTriangle size={20} />
                <div className="commit-warning-content">
                  <p className="commit-warning-title">File has been modified</p>
                  <p className="commit-warning-message">
                    The file in the repository has been modified since you loaded it.
                    Committing will overwrite those changes.
                  </p>
                </div>
              </div>
            )}

            {/* File exists at new location warning */}
            {fileExistsAtNewLocation && !conflictDetected && (
              <div className="commit-warning">
                <AlertTriangle size={20} />
                <div className="commit-warning-content">
                  <p className="commit-warning-title">File already exists</p>
                  <p className="commit-warning-message">
                    A file with this name already exists at the specified location.
                    Committing will overwrite the existing file.
                  </p>
                </div>
              </div>
            )}

            {/* Pull request option */}
            <div className="commit-extra-files">
              <label className="commit-form-label"><GitPullRequest size={14} /> Pull Request</label>
              <div className="commit-extra-files-options">
                <label className="commit-checkbox-label">
                  <input
                    type="checkbox"
                    checked={openPullRequest}
                    onChange={(e) => handleTogglePullRequest(e.target.checked)}
                    disabled={isCommitting}
                  />
                  <GitPullRequest size={14} />
                  <span>Commit to a new branch and open a pull request{branch ? ` into ${branch}` : ''}</span>
                </label>
                {openPullRequest && (
                  <>
                    <div className="github-selector-group">
                      <label htmlFor="pr-branch-input">
                        <GitBranch size={14} />
                        New branch *
                      </label>
                      <input
                        type="text"
                        id="pr-branch-input"
                        value={prBranch}
                        onChange={(e) => setPrBranch(e.target.value)}
                        disabled={isCommitting}
                        required
                        maxLength={200}
                      />
                    </div>
                    <label className="commit-checkbox-label">
                      <input
                        type="checkbox"
                        checked={prDraft}
                        onChange={(e) => setPrDraft(e.target.checked)}
                        disabled={isCommitting}
                      />
                      <span>Open as a draft</span>
                    </label>
                    <p className="commit-extra-files-hint">
                      The commit summary and description become the pull request's title and description.
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Extra files options */}
            <div className="commit-extra-files">
              <label className="commit-form-label"><FilePlusCorner size={14} /> Additional Files</label>
              <div className="commit-extra-files-options">
                <label className="commit-checkbox-label">
                  <input
                    type="checkbox"
                    checked={includeDiagramImage}
                    onChange={(e) => setIncludeDiagramImage(e.target.checked)}
                    disabled={isCommitting}
                  />
                  <Image size={14} />
                  <span>Include data flow diagram (.png)</span>
                </label>
                <label className="commit-checkbox-label">
                  <input
                    type="checkbox"
                    checked={includeMarkdownFile}
                    onChange={(e) => setIncludeMarkdownFile(e.target.checked)}
                    disabled={isCommitting}
                  />
                  <FileCode size={14} />
                  <span>Include markdown documentation (.md)</span>
                </label>
                {includeMarkdownFile && !includeDiagramImage && (
                  <p className="commit-extra-files-hint">
                    Markdown will include a Mermaid diagram since no image is selected.
                  </p>
                )}
                {includeMarkdownFile && includeDiagramImage && (
                  <p className="commit-extra-files-hint">
                    Markdown will reference the PNG diagram image.
                  </p>
                )}
              </div>
            </div>

            {/* Commit summary */}
            <div className="github-selector-group">
              <label>
                <GitBranch size={14} />
                Commit Summary *
              </label>
              <input
                type="text"
                id="commit-summary"
                value={commitSummary}
                onChange={(e) => setCommitSummary(e.target.value)}
                placeholder="Brief summary of changes"
                disabled={isCommitting}
                required
                maxLength={72}
              />
            </div>

            {/* Commit description */}
            <div className="github-selector-group">
              <label>
                <MessageSquare size={14} />
                Description (optional)
              </label>
              <textarea
                id="commit-description"
                value={commitDescription}
                onChange={(e) => setCommitDescription(e.target.value)}
                placeholder="Additional details about your changes..."
                disabled={isCommitting}
                rows={4}
              />
            </div>

            {/* Error message */}
            {error && (
              <div className="commit-error">
                <XCircle size={20} />
                <p className="commit-error-message">{error}</p>
              </div>
            )}
          </div>

          <div className="github-commit-modal-footer">
            <button
              type="button"
              className="cancel-button"
              onClick={handleClose}
              disabled={isCommitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="commit-button"
              disabled={isCommitting || !commitSummary.trim() || !owner || !repository || !branch || !filename.trim() || (openPullRequest && !prBranch.trim())}
            >
              {isCommitting ? (
                <>
                  <span className="commit-loading-spinner" />
                  {openPullRequest ? 'Opening pull request...' : 'Committing...'}
                </>
              ) : openPullRequest ? (
                <>
                  <GitPullRequest size={16} />
                  Commit & Open Pull Request
                </>
              ) : (
                <>
                  <GitBranch size={16} />
                  Commit Changes
                </>
              )}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}

/** Characters GitHub allows in a branch name, roughly (the server checks properly). */
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

/** e.g. threat-model/payments-api-20261210 */
function defaultPrBranch(filename: string): string {
  const slug = filename
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, '-')
    .replace(/[/]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'update';
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `threat-model/${slug}-${stamp}`;
}
