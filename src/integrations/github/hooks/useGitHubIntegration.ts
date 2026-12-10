/**
 * GitHub connection state for the editor: which domain is active, the linked
 * file's metadata, and the "connect GitHub" prompt.
 *
 * Tokens live on the server (GitHub App user tokens, encrypted). The browser
 * only knows whether a domain is connected. Connecting happens in a new tab
 * (GitHub's consent page), which reports back via a BroadcastChannel.
 */
import { useState, useCallback, useEffect, useRef } from 'react';
import type { GitHubAction, GitHubMetadata } from '@shared/github/types';
import type { GitHubDomain } from '@shared/github/domains';
import { getDefaultDomain, isValidDomain } from '@shared/github/domains';
import { GitHubApiClient, listCredentials, onGitHubConnectEvent, openGitHubConnect } from '../githubApi';

const DOMAIN_STORAGE_KEY = 'flowstate-github-domain';

const CONNECT_ERRORS: Record<string, string> = {
  denied: 'GitHub access was not granted.',
  expired: 'The GitHub sign-in expired. Try again.',
  failed: 'Could not connect GitHub. Try again.',
};

function initialDomain(): GitHubDomain {
  const saved = localStorage.getItem(DOMAIN_STORAGE_KEY);
  return saved && isValidDomain(saved) ? saved : getDefaultDomain();
}

export interface UseGitHubIntegrationResult {
  domain: GitHubDomain;
  githubMetadata: GitHubMetadata | null;
  isConnectModalOpen: boolean;
  isSettingsModalOpen: boolean;
  connectAction: GitHubAction | null;
  connectError: string | null;
  /** A GitHub tab is open and we're waiting for it to report back. */
  isConnecting: boolean;

  setDomain: (domain: GitHubDomain) => void;
  setGitHubMetadata: (metadata: GitHubMetadata | null) => void;
  closeConnectModal: () => void;
  openSettingsModal: () => void;
  closeSettingsModal: () => void;
  /** Open GitHub's authorization page for the active domain in a new tab. */
  startConnect: () => void;
  /** Resolve a client once the active domain is connected, prompting if needed; null if cancelled. */
  requireConnection: (action: GitHubAction) => Promise<GitHubApiClient | null>;
  /** Forget the cached "connected" state, e.g. after GitHub rejected the stored token. */
  invalidateCredentials: () => void;
}

export function useGitHubIntegration(initialMetadata: GitHubMetadata | null = null): UseGitHubIntegrationResult {
  const [domain, setDomainState] = useState<GitHubDomain>(initialDomain);
  const [githubMetadata, setGitHubMetadata] = useState<GitHubMetadata | null>(initialMetadata);
  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [connectAction, setConnectAction] = useState<GitHubAction | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);

  /** Domains with a stored token, as last seen from the server. */
  const connectedRef = useRef<Set<string> | null>(null);
  const pendingResolveRef = useRef<((client: GitHubApiClient | null) => void) | null>(null);
  const domainRef = useRef(domain);
  useEffect(() => {
    domainRef.current = domain;
  }, [domain]);

  const setDomain = useCallback((next: GitHubDomain) => {
    setDomainState(next);
    localStorage.setItem(DOMAIN_STORAGE_KEY, next);
  }, []);

  const settlePending = (client: GitHubApiClient | null) => {
    pendingResolveRef.current?.(client);
    pendingResolveRef.current = null;
  };

  const loadConnected = async (): Promise<Set<string>> => {
    try {
      connectedRef.current = new Set((await listCredentials()).map((c) => c.domain));
    } catch {
      connectedRef.current = new Set();
    }
    return connectedRef.current;
  };

  const closeConnectModal = useCallback(() => {
    setIsConnectModalOpen(false);
    setConnectAction(null);
    setConnectError(null);
    setIsConnecting(false);
    settlePending(null);
  }, []);

  const startConnect = useCallback(() => {
    setConnectError(null);
    setIsConnecting(true);
    openGitHubConnect(domain);
  }, [domain]);

  // The GitHub tab reports the outcome; on success, finish whatever asked for it.
  useEffect(
    () =>
      onGitHubConnectEvent(async (status) => {
        if (status === 'connected') {
          const connected = await loadConnected();
          setIsConnecting(false);
          if (pendingResolveRef.current && connected.has(domainRef.current)) {
            setIsConnectModalOpen(false);
            setConnectAction(null);
            settlePending(new GitHubApiClient(domainRef.current));
          }
        } else if (status !== 'installed') {
          setIsConnecting(false);
          setConnectError(CONNECT_ERRORS[status] ?? CONNECT_ERRORS.failed);
        }
      }),
    [],
  );

  const requireConnection = useCallback(
    async (action: GitHubAction): Promise<GitHubApiClient | null> => {
      const connected = connectedRef.current ?? (await loadConnected());
      if (connected.has(domain)) return new GitHubApiClient(domain);

      settlePending(null);
      return new Promise((resolve) => {
        pendingResolveRef.current = resolve;
        setConnectAction(action);
        setConnectError(null);
        setIsConnecting(false);
        setIsConnectModalOpen(true);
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
    isConnectModalOpen,
    isSettingsModalOpen,
    connectAction,
    connectError,
    isConnecting,
    setDomain,
    setGitHubMetadata,
    closeConnectModal,
    openSettingsModal: useCallback(() => setIsSettingsModalOpen(true), []),
    closeSettingsModal: useCallback(() => setIsSettingsModalOpen(false), []),
    startConnect,
    requireConnection,
    invalidateCredentials,
  };
}
