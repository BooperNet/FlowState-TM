/**
 * Read-only GitHub tools. Claude can list the repositories the GitHub App
 * reaches, but reads a repository's files only after the user allowed that
 * repository in this conversation (request_repo_access pauses the turn).
 *
 * Only GET requests are ever made here, although the user's token could also
 * write: that is enforced by only calling read methods of GitHubClient.
 */
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import type { GitHubClient } from '../github.ts';
import { assertName, assertPath, assertRef } from '../github.ts';
import { ToolInputError } from './modelTools.ts';

/** Characters of one file returned to Claude. */
const MAX_FILE_CHARS = 60_000;
/** Entries of a directory listing returned to Claude. */
const MAX_LIST_ENTRIES = 400;

const repository = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/, 'use owner/repo')
  .describe('owner/repo');
const ref = z.string().min(1).max(255).optional().describe('Branch, tag or commit; defaults to the default branch');

const RequestAccess = z.strictObject({
  repository,
  reason: z.string().trim().min(1).max(500).describe('Shown to the user: what you want to learn from it'),
});
const ListFiles = z.strictObject({
  repository,
  path: z.string().max(1024).optional().describe('Directory to list; omit for the whole repository'),
  ref,
});
const ReadFile = z.strictObject({ repository, path: z.string().min(1).max(1024), ref });

function jsonSchema(schema: z.ZodType): Anthropic.Beta.BetaTool.InputSchema {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest as Anthropic.Beta.BetaTool.InputSchema;
}

export const REQUEST_ACCESS_TOOL = 'request_repo_access';

export const REPO_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'list_repositories',
    description:
      'List the GitHub repositories you could ask to read (where the FlowState GitHub App is installed), and which ones the user already allowed.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: REQUEST_ACCESS_TOOL,
    description:
      'Ask the user for read access to one repository, to learn how the system works from its code and docs. ' +
      'The user sees your reason and allows or denies it; wait for the answer before reading. Ask for one repository at a time.',
    input_schema: jsonSchema(RequestAccess),
  },
  {
    name: 'list_repo_files',
    description: `List files under a directory of an allowed repository (recursive, at most ${MAX_LIST_ENTRIES} entries).`,
    input_schema: jsonSchema(ListFiles),
  },
  {
    name: 'read_repo_file',
    description: `Read a text file from an allowed repository (first ${MAX_FILE_CHARS} characters).`,
    input_schema: jsonSchema(ReadFile),
  },
];

export const REPO_TOOL_NAMES = new Set(REPO_TOOLS.map((t) => t.name));

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new ToolInputError(r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return r.data;
}

export function parseAccessRequest(input: unknown): { repository: string; reason: string } {
  return parse(RequestAccess, input);
}

/** Case-insensitive match against the grant list, as GitHub names are. */
export function isGranted(grants: string[], repo: string): boolean {
  return grants.some((g) => g.toLowerCase() === repo.toLowerCase());
}

export interface RepoToolContext {
  github: () => Promise<GitHubClient>;
  grants: string[];
  /** A one-line description of what happened, for the chat's activity list. */
  activity: (label: string) => void;
}

function split(repo: string): [string, string] {
  const [owner, name] = repo.split('/');
  try {
    assertName(owner, 'owner');
    assertName(name, 'repository');
  } catch {
    throw new ToolInputError(`invalid repository ${repo}`);
  }
  return [owner, name];
}

function requireGrant(ctx: RepoToolContext, repo: string): void {
  if (!isGranted(ctx.grants, repo)) {
    throw new ToolInputError(`No access to ${repo}. Call ${REQUEST_ACCESS_TOOL} first and wait for the user to allow it.`);
  }
}

async function defaultRef(client: GitHubClient, owner: string, name: string, given?: string): Promise<string> {
  if (given) {
    try {
      assertRef(given);
    } catch {
      throw new ToolInputError('invalid ref');
    }
    return given;
  }
  return (await client.getRepository(owner, name)).default_branch;
}

/** Run a GitHub tool (not request_repo_access, which the agent loop handles). */
export async function runRepoTool(ctx: RepoToolContext, toolName: string, input: unknown): Promise<string> {
  if (toolName === 'list_repositories') {
    const client = await ctx.github();
    const repos = await client.listAccessibleRepositories(1);
    ctx.activity('Listed GitHub repositories');
    if (repos.length === 0) return 'No repositories: the GitHub App is not installed on any repository you can reach.';
    return repos
      .map((r) => `${r.full_name}${isGranted(ctx.grants, r.full_name) ? ' (allowed)' : ''}${r.description ? ` - ${r.description}` : ''}`)
      .join('\n');
  }

  if (toolName === 'list_repo_files') {
    const args = parse(ListFiles, input);
    requireGrant(ctx, args.repository);
    const [owner, name] = split(args.repository);
    const prefix = (args.path ?? '').replace(/^\/+|\/+$/g, '');
    if (prefix) {
      try {
        assertPath(prefix);
      } catch {
        throw new ToolInputError('invalid path');
      }
    }
    const client = await ctx.github();
    const at = await defaultRef(client, owner, name, args.ref);
    const { entries, truncated } = await client.listTree(owner, name, at);
    const under = prefix ? entries.filter((e) => e.path.startsWith(`${prefix}/`)) : entries;
    ctx.activity(`Listed ${args.repository}${prefix ? `/${prefix}` : ''}`);
    const lines = under.slice(0, MAX_LIST_ENTRIES).map((e) => (e.type === 'tree' ? `${e.path}/` : `${e.path} (${e.size ?? 0} B)`));
    const more = under.length > MAX_LIST_ENTRIES ? `\n… ${under.length - MAX_LIST_ENTRIES} more; list a subdirectory.` : '';
    const cut = truncated ? '\n(GitHub truncated this listing: the repository is very large.)' : '';
    return `${args.repository}@${at}\n${lines.join('\n') || '(empty)'}${more}${cut}`;
  }

  if (toolName === 'read_repo_file') {
    const args = parse(ReadFile, input);
    requireGrant(ctx, args.repository);
    const [owner, name] = split(args.repository);
    try {
      assertPath(args.path);
    } catch {
      throw new ToolInputError('invalid path');
    }
    const client = await ctx.github();
    const { content } = await client.getFileContent(owner, name, args.path, args.ref);
    ctx.activity(`Read ${args.repository}/${args.path}`);
    if (content.includes('\u0000')) return 'This is a binary file.';
    const cut = content.length > MAX_FILE_CHARS ? `\n… (${content.length - MAX_FILE_CHARS} more characters not shown)` : '';
    return content.slice(0, MAX_FILE_CHARS) + cut;
  }

  throw new ToolInputError(`Unknown tool ${toolName}`);
}
