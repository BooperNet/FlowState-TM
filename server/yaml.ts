import * as yaml from 'js-yaml';
import { parseYaml } from '../src/utils/yaml/yamlParser';
import { updateYamlTopLevelField } from '../src/utils/yaml/yamlFieldUpdater';
import { normalizeYamlWhitespace } from '../src/utils/yaml/yamlFormatter';
import type { ThreatModel } from '../src/types/threatModel';

export const MAX_MODEL_BYTES = 2 * 1024 * 1024;

export class InvalidModelError extends Error {}

/**
 * Full validation (YAML + JSON schema), used when a model enters the system:
 * create, import, copy. Same parser the editor uses, so anything accepted here
 * opens in the editor.
 */
export function validateModel(content: string): ThreatModel {
  if (Buffer.byteLength(content, 'utf8') > MAX_MODEL_BYTES) {
    throw new InvalidModelError('model exceeds 2 MB');
  }
  try {
    return parseYaml(content);
  } catch (err) {
    throw new InvalidModelError(err instanceof Error ? err.message : 'invalid threat model', { cause: err });
  }
}

/**
 * Light check for autosaves: the content must be well-formed YAML, but the
 * schema is not enforced, so an in-progress edit is never rejected and lost.
 * Returns the model name if one is present.
 */
export function readName(content: string): string | null {
  if (Buffer.byteLength(content, 'utf8') > MAX_MODEL_BYTES) {
    throw new InvalidModelError('model exceeds 2 MB');
  }
  let doc: unknown;
  try {
    doc = yaml.load(content, { schema: yaml.FAILSAFE_SCHEMA });
  } catch (err) {
    throw new InvalidModelError(err instanceof Error ? err.message : 'invalid YAML', { cause: err });
  }
  if (doc && typeof doc === 'object' && 'name' in doc && typeof doc.name === 'string' && doc.name.trim()) {
    return doc.name.trim().slice(0, 200);
  }
  return null;
}

/**
 * The editor's canonical whitespace. Applied when a model enters the system
 * so opening it doesn't immediately rewrite (and re-save) the file.
 */
export function normalizeModelYaml(content: string): string {
  return normalizeYamlWhitespace(content);
}

export function renameModelYaml(content: string, name: string): string {
  return updateYamlTopLevelField(content, 'name', name);
}
