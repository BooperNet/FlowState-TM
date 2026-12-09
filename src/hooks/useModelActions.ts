import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import type { GitHubMetadata } from '@shared/github/types';
import { createModel } from '../api/models';
import { errorMessage } from '../api/http';
import { useToast } from '../contexts/ToastContext';

export const modelPath = (id: string) => `/m/${encodeURIComponent(id)}`;

/** Create models on the server and move the editor to them. */
export function useModelActions() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const openModel = useCallback((id: string, opts: { replace?: boolean } = {}) => navigate(modelPath(id), opts), [navigate]);

  /** Validate + store content as a new model and open it. Resolves false on failure (already toasted). */
  const createAndOpen = useCallback(
    async (content: string, github?: GitHubMetadata | null, opts: { replace?: boolean } = {}): Promise<boolean> => {
      try {
        const model = await createModel(content, github);
        openModel(model.id, opts);
        return true;
      } catch (err) {
        showToast(errorMessage(err, 'Could not create the threat model'), 'error');
        return false;
      }
    },
    [openModel, showToast],
  );

  return { openModel, createAndOpen };
}
