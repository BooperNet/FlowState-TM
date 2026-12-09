// ============================================================================
// YAML Serialization
//
// The threat model object is the single source of truth. The YAML text is
// always generated from it, in one canonical layout, so the same model always
// produces the same text (small, stable git diffs). Comments in hand-written
// YAML are not preserved.
// ============================================================================

import * as yaml from 'js-yaml';
import type { ThreatModel } from '../../types/threatModel';

/** Top-level keys, in threat_model.schema.json order. */
export const TOP_LEVEL_KEY_ORDER = [
  'schema_version',
  'name',
  'description',
  'participants',
  'assets',
  'components',
  'data_flows',
  'boundaries',
  'threats',
  'controls',
] as const;

/**
 * Item keys per section. Follows the bundled templates and the AI prompt
 * (positions before descriptions), so existing files change as little as possible.
 */
export const ITEM_KEY_ORDER: Record<string, readonly string[]> = {
  assets: ['ref', 'name', 'description'],
  components: ['ref', 'name', 'component_type', 'color', 'x', 'y', 'description', 'assets'],
  data_flows: ['ref', 'source', 'destination', 'source_point', 'destination_point', 'direction', 'label'],
  boundaries: ['ref', 'name', 'description', 'x', 'y', 'width', 'height', 'components'],
  threats: [
    'ref', 'name', 'description', 'affected_components', 'affected_data_flows', 'affected_assets',
    'status', 'status_link', 'status_note',
  ],
  controls: ['ref', 'name', 'description', 'mitigates', 'implemented_in', 'status', 'status_link', 'status_note'],
};

const NUMERIC_KEYS = new Set(['x', 'y', 'width', 'height']);

const DUMP_OPTIONS: yaml.DumpOptions = {
  indent: 2,
  lineWidth: -1,
  noRefs: true,
  sortKeys: false,
};

/** Known keys first (in `order`), then any others in their existing order. */
function orderedEntries(obj: Record<string, unknown>, order: readonly string[]): [string, unknown][] {
  const known = order.filter((k) => k in obj).map((k): [string, unknown] => [k, obj[k]]);
  const rest = Object.entries(obj).filter(([k]) => !order.includes(k));
  return [...known, ...rest];
}

/** Drop empty values, round coordinates, and put keys in canonical order. */
function cleanItem(item: Record<string, unknown>, order: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of orderedEntries(item, order)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = NUMERIC_KEYS.has(key) && typeof value === 'number' ? Math.round(value) : value;
  }
  return out;
}

function dump(value: unknown, flowLevel: number): string {
  // js-yaml quotes the key `y` because YAML 1.1 reads it as a boolean.
  // Our parser uses the failsafe schema, so a bare `y:` is safe and reads better.
  return yaml
    .dump(value, { ...DUMP_OPTIONS, flowLevel })
    .trimEnd()
    .replace(/^(\s*(?:- )?)'y':/gm, '$1y:');
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((line) => (line === '' ? line : pad + line))
    .join('\n');
}

/**
 * Serialize a threat model to its canonical YAML text.
 *
 * Layout: top-level fields first, then each section after one blank line,
 * one blank line between items, short arrays inside items in flow style
 * (`assets: [a, b]`), and a trailing newline.
 */
export function modelToYaml(threatModel: ThreatModel): string {
  const model = threatModel as unknown as Record<string, unknown>;
  const chunks: { section: boolean; text: string }[] = [];

  for (const [key, value] of orderedEntries(model, TOP_LEVEL_KEY_ORDER)) {
    if (value === undefined || value === null) continue;
    const itemOrder = ITEM_KEY_ORDER[key];
    if (itemOrder && Array.isArray(value)) {
      const items = value.map((item) =>
        indent(dump([cleanItem(item as Record<string, unknown>, itemOrder)], 2), 2),
      );
      chunks.push({ section: true, text: items.length ? `${key}:\n${items.join('\n\n')}` : `${key}: []` });
    } else {
      if (Array.isArray(value) && value.length === 0) continue;
      chunks.push({ section: false, text: dump({ [key]: value }, 3) });
    }
  }

  let out = '';
  chunks.forEach((chunk, i) => {
    if (i > 0) out += chunk.section || chunks[i - 1].section ? '\n\n' : '\n';
    out += chunk.text;
  });
  return out + '\n';
}

/**
 * Best-effort check for YAML comments (full-line or trailing `# ...`), used to
 * warn that they will be dropped. Skips block scalar (`|`, `>`) content and
 * quoted strings.
 */
export function hasYamlComments(content: string): boolean {
  let blockParentIndent = -1;
  for (const line of content.split('\n')) {
    const trimmed = line.trimStart();
    const lineIndent = line.length - trimmed.length;
    if (blockParentIndent >= 0) {
      if (trimmed === '' || lineIndent > blockParentIndent) continue;
      blockParentIndent = -1;
    }
    if (trimmed.startsWith('#')) return true;
    const unquoted = trimmed.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""');
    if (/\s#/.test(unquoted)) return true;
    if (/:\s*[|>][-+0-9]*$/.test(unquoted) || /^-\s*[|>][-+0-9]*$/.test(unquoted)) {
      // The key's indent: sequence dashes (`- `) count as indentation.
      blockParentIndent = lineIndent + (trimmed.match(/^(?:-\s+)*/)?.[0].length ?? 0);
    }
  }
  return false;
}
