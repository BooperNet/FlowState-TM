import type { GitHubMetadata } from '@shared/github/types';
import { parseIssueUrl } from '@shared/github/domains';
import type { ControlSyncResult, SyncResult } from '@shared/api';
import type { ControlStatus, ThreatModel } from '../src/types/threatModel';
import { GitHubApiError, mapLimit, type GitHubClient } from './github.ts';
import type { GitHubIssue } from '@shared/github/types';

export function issueToControlStatus(issue: GitHubIssue): ControlStatus {
  if (issue.state === 'closed') return issue.state_reason === 'not_planned' ? 'Cancelled' : 'Done';
  const labels = issue.labels.map((l) => l.name.toLowerCase());
  return labels.includes('in progress') || labels.includes('in-progress') ? 'In Progress' : 'To Do';
}

/**
 * Compare the model with its linked GitHub file and refresh control statuses
 * from linked issues. Issue lookups run in parallel on the server instead of
 * one browser round trip each.
 */
export async function syncWithGitHub(client: GitHubClient, meta: GitHubMetadata, model: ThreatModel): Promise<SyncResult> {
  const { owner, repository: repo, path, branch } = meta;
  const result: SyncResult = { fileConflict: false, controlsSynced: [] };

  const remoteSha = await client.getFileSha(owner, repo, path, branch);
  if (remoteSha === null) throw new GitHubApiError(`${path} no longer exists on ${branch}`, 404);
  if (remoteSha !== meta.sha) {
    result.fileConflict = true;
    result.fileUpdatedAt = (await client.getLatestCommitDate(owner, repo, path, branch).catch(() => null)) ?? new Date().toISOString();
  }

  const linked = (model.controls ?? []).filter((c) => c.status_link);
  result.controlsSynced = (
    await mapLimit(linked, 6, async (control): Promise<ControlSyncResult | null> => {
      const entry: ControlSyncResult = {
        ref: control.ref,
        name: control.name,
        statusLink: control.status_link,
        oldStatus: control.status,
        synced: false,
      };
      const issue = parseIssueUrl(control.status_link!);
      if (!issue) return { ...entry, error: 'Invalid issue URL format' };
      // Only issues in the linked repository are synced.
      if (issue.domain !== meta.domain || issue.owner !== owner || issue.repo !== repo) return null;
      try {
        const status = issueToControlStatus(await client.getIssue(issue.owner, issue.repo, issue.number));
        return { ...entry, synced: true, newStatus: status };
      } catch (err) {
        if (err instanceof GitHubApiError && err.status === 404) {
          return { ...entry, issueMissing: true, error: 'Issue not found (404)' };
        }
        return { ...entry, error: err instanceof Error ? err.message : 'Unknown error' };
      }
    })
  ).filter((r): r is ControlSyncResult => r !== null);

  return result;
}
