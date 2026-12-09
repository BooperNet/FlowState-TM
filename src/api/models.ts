import type { GitHubMetadata } from '@shared/github/types';
import type {
  ConflictResponse,
  GitHubCommitRequest,
  GitHubCommitResponse,
  ModelDetail,
  ModelSummary,
  ShareResponse,
  SyncResult,
  UpdateModelRequest,
  UpdateModelResponse,
} from '@shared/api';
import { api, ApiError } from './http';

export const listModels = () => api<{ models: ModelSummary[] }>('GET', '/models').then((r) => r.models);

export const getModel = (id: string, signal?: AbortSignal) => api<ModelDetail>('GET', `/models/${id}`, { signal });

export const createModel = (content: string, github?: GitHubMetadata | null) =>
  api<ModelDetail>('POST', '/models', { body: { content, github } });

export const deleteModel = (id: string) => api<void>('DELETE', `/models/${id}`);

export const renameModel = (id: string, name: string) => api<UpdateModelResponse>('PATCH', `/models/${id}`, { body: { name } });

export const duplicateModel = (id: string, name?: string) =>
  api<ModelDetail>('POST', `/models/${id}/duplicate`, { body: name ? { name } : {} });

export const shareModel = (id: string) => api<ShareResponse>('POST', `/models/${id}/shares`).then((r) => r.token);

export const copySharedModel = (token: string) => api<ModelDetail>('POST', `/shares/${encodeURIComponent(token)}/copy`);

export type SaveResult = { ok: true; saved: UpdateModelResponse } | { ok: false; current: ModelDetail };

/** Save with optimistic versioning. A 409 resolves with the server's current model. */
export async function saveModel(id: string, body: UpdateModelRequest, opts: { keepalive?: boolean } = {}): Promise<SaveResult> {
  try {
    return { ok: true, saved: await api<UpdateModelResponse>('PUT', `/models/${id}`, { body, keepalive: opts.keepalive }) };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === 'conflict') {
      return { ok: false, current: (err.body as unknown as ConflictResponse).current };
    }
    throw err;
  }
}

export const commitToGitHub = (id: string, body: GitHubCommitRequest) =>
  api<GitHubCommitResponse>('POST', `/models/${id}/github/commit`, { body });

export const syncWithGitHub = (id: string) => api<SyncResult>('POST', `/models/${id}/github/sync`);
