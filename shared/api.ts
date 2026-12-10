/**
 * Wire types for the FlowState API. Shared by the server and the web client so
 * both sides agree on the contract at compile time.
 */
import type { GitHubMetadata, CommitFile } from './github/types';
import type { ControlStatus } from '../src/types/threatModel';

export interface ModelSummary {
  id: string;
  name: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  github: GitHubMetadata | null;
}

export interface ModelDetail extends ModelSummary {
  content: string;
}

export interface CreateModelRequest {
  content: string;
  github?: GitHubMetadata | null;
}

export interface UpdateModelRequest {
  content: string;
  /** Version the client last saw. A mismatch returns 409 with the current model. */
  baseVersion: number;
  /** Omit to keep the stored metadata; null to unlink from GitHub. */
  github?: GitHubMetadata | null;
}

export interface UpdateModelResponse {
  version: number;
  updatedAt: number;
  name: string;
}

export interface ConflictResponse {
  error: 'conflict';
  current: ModelDetail;
}

export interface ShareResponse {
  token: string;
}

export interface ApiErrorBody {
  error: string;
  message?: string;
  [key: string]: unknown;
}

export interface MeResponse {
  email: string;
}

// ── GitHub ──────────────────────────────────────────────────────────────────

export interface GitHubCredentialInfo {
  domain: string;
  login: string;
  createdAt: number;
}

/** How the browser reaches the GitHub App. */
export interface GitHubAppInfo {
  /** False when the server has no GitHub App configured. */
  configured: boolean;
  /** Where to install the App on more accounts or repositories. */
  installUrl: string | null;
}

export interface GitHubThreatModelFile {
  name: string;
  path: string;
  sha: string;
  size: number;
}

export interface GitHubCommitRequest {
  domain: string;
  owner: string;
  repo: string;
  branch: string;
  path: string;
  message: string;
  /** Blob SHA of the file being replaced; omit when creating a new file. */
  sha?: string;
  /** YAML to commit. It is also saved to the model. */
  content: string;
  baseVersion: number;
  /** Extra files committed atomically with the YAML (diagram PNG, markdown). */
  attachments?: CommitFile[];
  /**
   * Commit to a new branch made from `branch` instead, then open a pull
   * request from it into `branch`.
   */
  pullRequest?: GitHubPullRequestRequest;
}

export interface GitHubPullRequestRequest {
  /** New branch to create; must not exist yet. */
  branch: string;
  title: string;
  body?: string;
  draft?: boolean;
}

export interface GitHubCommitResponse {
  model: UpdateModelResponse & { github: GitHubMetadata };
  commitSha: string;
  fileCount: number;
  /** The pull request that was opened, when one was asked for. */
  pullRequest?: { number: number; url: string };
  /** Set when the commit worked but opening the pull request failed. */
  pullRequestError?: string;
}

export interface ControlSyncResult {
  ref: string;
  name: string;
  oldStatus?: ControlStatus;
  newStatus?: ControlStatus;
  statusLink?: string;
  synced: boolean;
  /** The linked issue no longer exists: the client drops status_link. */
  issueMissing?: boolean;
  error?: string;
}

export interface SyncResult {
  fileConflict: boolean;
  fileUpdatedAt?: string;
  controlsSynced: ControlSyncResult[];
}
