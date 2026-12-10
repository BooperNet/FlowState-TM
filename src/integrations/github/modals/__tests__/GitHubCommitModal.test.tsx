import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GitHubCommitModal } from '../GitHubCommitModal';
import type { GitHubApiClient } from '../../githubApi';
import type { GitHubMetadata } from '@shared/github/types';
import type { CommitHandler } from '../../hooks/useGitHubOperations';

const metadata: GitHubMetadata = {
  domain: 'github.com',
  owner: 'acme',
  repository: 'app',
  branch: 'main',
  path: '.threat-models/payments.yaml',
  sha: 'old-sha',
  loadedAt: 0,
};

const client = { getFileSha: vi.fn().mockResolvedValue('old-sha') } as unknown as GitHubApiClient;

function setup(onCommit: CommitHandler, meta: GitHubMetadata = metadata) {
  const onClose = vi.fn();
  render(
    <GitHubCommitModal
      isOpen
      metadata={meta}
      threatModelName="Payments"
      domain="github.com"
      getApiClient={async () => client}
      onClose={onClose}
      onCommit={onCommit}
    />,
  );
  return { onClose };
}

describe('GitHubCommitModal pull requests', () => {
  it('commits to a new branch, opens a pull request and shows its link', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<CommitHandler>().mockResolvedValue({ pullRequest: { number: 7, url: 'https://github.com/acme/app/pull/7' } });
    const { onClose } = setup(onCommit);

    await user.click(screen.getByRole('checkbox', { name: /open a pull request into main/i }));
    const branchInput = screen.getByRole('textbox', { name: /^new branch/i }) as HTMLInputElement;
    expect(branchInput.value).toMatch(/^threat-model\/payments-\d{8}$/);
    await user.clear(branchInput);
    await user.type(branchInput, 'threat-model/payments-review');
    await user.click(screen.getByRole('checkbox', { name: /draft/i }));
    await user.type(screen.getByPlaceholderText(/additional details/i), 'Adds the new threats');
    await user.click(screen.getByRole('button', { name: /commit & open pull request/i }));

    await waitFor(() => expect(onCommit).toHaveBeenCalled());
    const args = onCommit.mock.calls[0];
    expect(args.slice(0, 4)).toEqual(['acme', 'app', 'main', '.threat-models/payments.yaml']);
    expect(args[7]).toEqual({ branch: 'threat-model/payments-review', title: 'Update threat model: Payments', body: 'Adds the new threats', draft: true });

    const link = await screen.findByRole('link', { name: /view pull request/i });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/app/pull/7');
    expect(screen.getByText(/pull request #7 opened/i)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('refuses a new branch that equals the base branch', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<CommitHandler>();
    setup(onCommit);
    await user.click(screen.getByRole('checkbox', { name: /open a pull request/i }));
    const branchInput = screen.getByRole('textbox', { name: /^new branch/i });
    await user.clear(branchInput);
    await user.type(branchInput, 'main');
    await user.click(screen.getByRole('button', { name: /commit & open pull request/i }));
    expect(await screen.findByText(/must differ from the base branch/i)).toBeInTheDocument();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits directly and closes when no pull request is asked for', async () => {
    const user = userEvent.setup();
    const onCommit = vi.fn<CommitHandler>().mockResolvedValue({});
    const { onClose } = setup(onCommit);
    await user.click(screen.getByRole('button', { name: /commit changes/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onCommit.mock.calls[0][7]).toBeUndefined();
  });

  it('shows the linked pull request for a branch that has one', () => {
    setup(vi.fn<CommitHandler>(), { ...metadata, branch: 'threat-model/x', pullRequest: 12 });
    expect(screen.getByRole('link', { name: '#12' })).toHaveAttribute('href', 'https://github.com/acme/app/pull/12');
  });
});
