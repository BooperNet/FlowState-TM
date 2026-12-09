/**
 * GitHub connection state for the editor: which domain is active, the linked
 * file's metadata, and the token prompt.
 *
 * Tokens live on the server (encrypted). `requirePat` only checks whether one
 * is stored and prompts for it if not; nothing token-related is kept in the
 * browser.
 */
import { useState, useCallback, useRef } from 'react';
import type { GitHubAction, GitHubMetadata } from '@shared/github/types';
import type { GitHubDomain } from '@shared/github/domains';
import { getDefaultDomain, isValidDomain } from '@shared/github/domains';
import { GitHubApiClient, listCredentials, storeCredential } from '../githubApi';
import { ApiError } from '../../../api/http';

const DOMAIN_STORAGE_KEY = 'flowstate-github-domain';

function initialDomain(): GitHubDomain {
  const saved = localStorage.getItem(DOMAIN_STORAGE_KEY);
  return saved && isValidDomain(saved) ? saved : getDefaultDomain();
}

export interface UseGitHubIntegrationResult {
  domain: GitHubDomain;
  githubMetadata: GitHubMetadata | null;
  isPatModalOpen: boolean;
  isSettingsModalOpen: boolean;
  patModalAction: GitHubAction | null;
  patError: string | null;
  isValidatingPat: boolean;

  setDomain: (domain: GitHubDomain) => void;
  setGitHubMetadata: (metadata: GitHubMetadata | null) => void;
  closePatModal: () => void;
  openSettingsModal: () => void;
  closeSettingsModal: () => void;
  /** Validate and store a token on the server. Resolves true on success. */
  submitPat: (token: string) => Promise<boolean>;
  /** Resolve a client once a token is stored for the active domain, prompting if needed; null if cancelled. */
  requirePat: (action: GitHubAction) => Promise<GitHubApiClient | null>;
  /** Forget the cached "connected" state, e.g. after GitHub rejected the stored token. */
  invalidateCredentials: () => void;
}

export function useGitHubIntegration(initialMetadata: GitHubMetadata | null = null): UseGitHubIntegrationResult {
  const [domain, setDomainState] = useState<GitHubDomain>(initialDomain);
  const [githubMetadata, setGitHubMetadata] = useState<GitHubMetadata | null>(initialMetadata);
  const [isPatModalOpen, setIsPatModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [patModalAction, setPatModalAction] = useState<GitHubAction | null>(null);
  const [patError, setPatError] = useState<string | null>(null);
  const [isValidatingPat, setIsValidatingPat] = useState(false);

  /** Domains with a stored token, as last seen from the server. */
  const connectedRef = useRef<Set<string> | null>(null);
  const pendingResolveRef = useRef<((client: GitHubApiClient | null) => void) | null>(null);

  const setDomain = useCallback((next: GitHubDomain) => {
    setDomainState(next);
    localStorage.setItem(DOMAIN_STORAGE_KEY, next);
  }, []);

  const settlePending = (client: GitHubApiClient | null) => {
    pendingResolveRef.current?.(client);
    pendingResolveRef.current = null;
  };

  const closePatModal = useCallback(() => {
    setIsPatModalOpen(false);
    setPatModalAction(null);
    setPatError(null);
    settlePending(null);
  }, []);

  const submitPat = useCallback(
    async (token: string): Promise<boolean> => {
      setIsValidatingPat(true);
      setPatError(null);
      try {
        await storeCredential(domain, { token, action: patModalAction ?? 'load' });
        connectedRef.current = new Set([...(connectedRef.current ?? []), domain]);
        setIsPatModalOpen(false);
        setPatModalAction(null);
        settlePending(new GitHubApiClient(domain));
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'github_token_rejected') {
          const missing = (err.body?.missingPermissions as string[] | undefined)?.join(', ') || 'unknown permissions';
          const type = err.body?.tokenType === 'classic' ? ' (classic PAT)' : err.body?.tokenType === 'fine-grained' ? ' (fine-grained PAT)' : '';
          setPatError(`Token is missing required permissions${type}: ${missing}. Create a token with the right permissions.`);
        } else {
          setPatError(err instanceof Error ? err.message : 'Failed to validate token. Please try again.');
        }
        return false;
      } finally {
        setIsValidatingPat(false);
      }
    },
    [domain, patModalAction],
  );

  const requirePat = useCallback(
    async (action: GitHubAction): Promise<GitHubApiClient | null> => {
      if (!connectedRef.current) {
        try {
          connectedRef.current = new Set((await listCredentials()).map((c) => c.domain));
        } catch {
          connectedRef.current = new Set();
        }
      }
      if (connectedRef.current.has(domain)) return new GitHubApiClient(domain);

      settlePending(null);
      return new Promise((resolve) => {
        pendingResolveRef.current = resolve;
        setPatModalAction(action);
        setPatError(null);
        setIsPatModalOpen(true);
      });
    },
    [domain],
  );

  const invalidateCredentials = useCallback(() => {
    connectedRef.current = null;
  }, []);

  return {
    domain,
    githubMetadata,
    isPatModalOpen,
    isSettingsModalOpen,
    patModalAction,
    patError,
    isValidatingPat,
    setDomain,
    setGitHubMetadata,
    closePatModal,
    openSettingsModal: useCallback(() => setIsSettingsModalOpen(true), []),
    closeSettingsModal: useCallback(() => setIsSettingsModalOpen(false), []),
    submitPat,
    requirePat,
    invalidateCredentials,
  };
}
