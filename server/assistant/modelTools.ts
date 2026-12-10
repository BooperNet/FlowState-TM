/**
 * Tools that edit the assistant's working copy of the threat model. Each call
 * is validated (input shape, references, then the full JSON schema); a failed
 * call leaves the draft unchanged and tells Claude what was wrong.
 */
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import type { Direction, ThreatModel } from '../../src/types/threatModel';
import { modelToYaml } from '../../src/utils/yaml/yamlFormatter';
import { parseYaml } from '../../src/utils/yaml/yamlParser';
import { generateDataFlowRef, slugify } from '../../src/utils/refGenerators';
import { COLLECTIONS, pruneDanglingRefs, type Collection } from '@shared/assistant/diff';

export class ToolInputError extends Error {}

const ref = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/, 'refs use letters, digits, - and _');
const flowRef = z.string().regex(/^[a-zA-Z0-9_<>-]{1,200}$/);
const refs = z.array(ref).max(200);
const text = z.string().max(20_000);
const name = z.string().trim().min(1).max(200);
const coord = z.number().finite().min(-100_000).max(100_000);
const size = z.number().finite().min(20).max(100_000);
const point = z.union([z.enum(['top-1', 'top-2', 'top-3', 'right-1', 'right-2', 'right-3', 'bottom-1', 'bottom-2', 'bottom-3', 'left-1', 'left-2', 'left-3']), z.literal('')]);

const SetModelInfo = z.strictObject({
  name: name.optional(),
  description: text.optional(),
  participants: z.array(z.string().max(200)).max(100).optional(),
});

const UpsertAsset = z.strictObject({ ref: ref.optional(), name: name.optional(), description: text.optional() });

const UpsertComponent = z.strictObject({
  ref: ref.optional(),
  name: name.optional(),
  component_type: z.enum(['internal', 'external', 'data_store']).optional(),
  description: text.optional(),
  assets: refs.optional(),
  x: coord.optional(),
  y: coord.optional(),
});

const UpsertDataFlow = z.strictObject({
  ref: flowRef.optional(),
  source: ref.optional(),
  destination: ref.optional(),
  direction: z.enum(['unidirectional', 'bidirectional']).optional(),
  label: z.string().max(200).optional(),
  source_point: point.optional(),
  destination_point: point.optional(),
});

const UpsertBoundary = z.strictObject({
  ref: ref.optional(),
  name: name.optional(),
  description: text.optional(),
  components: refs.optional(),
  x: coord.optional(),
  y: coord.optional(),
  width: size.optional(),
  height: size.optional(),
});

const UpsertThreat = z.strictObject({
  ref: ref.optional(),
  name: name.optional(),
  description: text.optional(),
  affected_components: refs.optional(),
  affected_data_flows: z.array(flowRef).max(200).optional(),
  affected_assets: refs.optional(),
  status: z.enum(['Mitigate', 'Accept', 'Dismiss', 'Evaluate']).optional(),
  status_note: text.optional(),
});

const UpsertControl = z.strictObject({
  ref: ref.optional(),
  name: name.optional(),
  description: text.optional(),
  mitigates: refs.optional(),
  implemented_in: refs.optional(),
  status: z.enum(['To Do', 'In Progress', 'Done', 'Cancelled']).optional(),
  status_note: text.optional(),
});

const RemoveEntity = z.strictObject({ collection: z.enum(COLLECTIONS), ref: flowRef });

const UPSERTS: Record<string, { collection: Collection; schema: z.ZodType; required: string[]; what: string }> = {
  upsert_asset: { collection: 'assets', schema: UpsertAsset, required: ['name'], what: 'an asset (data or capability worth protecting)' },
  upsert_component: {
    collection: 'components',
    schema: UpsertComponent,
    required: ['name', 'component_type'],
    what:
      'a component (process, service, external actor or data store). x and y are its top-left corner on the canvas; ' +
      'a component created without them is placed below the diagram or inside its boundary',
  },
  upsert_data_flow: {
    collection: 'data_flows',
    schema: UpsertDataFlow,
    required: ['source', 'destination'],
    what:
      'a data flow between two components. source_point and destination_point are the handles it attaches to (side, then 1-3 ' +
      'left-to-right or top-to-bottom); leave them out and the sides facing each other are picked after your turn',
  },
  upsert_boundary: {
    collection: 'boundaries',
    schema: UpsertBoundary,
    required: ['name'],
    what:
      'a trust boundary grouping components. Without x, y, width and height its box fits around its components; ' +
      'set all four only to draw a fixed box',
  },
  upsert_threat: { collection: 'threats', schema: UpsertThreat, required: ['name'], what: 'a threat' },
  upsert_control: { collection: 'controls', schema: UpsertControl, required: ['name'], what: 'a control (mitigation)' },
};

function jsonSchema(schema: z.ZodType): Anthropic.Beta.BetaTool.InputSchema {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest as Anthropic.Beta.BetaTool.InputSchema;
}

export const MODEL_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_model',
    description: 'Return the working copy of the threat model as YAML, including every edit you made in this turn.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_model_info',
    description: "Set the model's name, description (scope) or participants. Omitted fields are unchanged.",
    input_schema: jsonSchema(SetModelInfo),
  },
  ...Object.entries(UPSERTS).map(([toolName, u]) => ({
    name: toolName,
    description:
      `Create or update ${u.what}. With the ref of an existing entry, only the fields you pass change; ` +
      `list fields replace the whole list, and an empty string clears a text field. ` +
      `Without a ref (or with a new one), a new entry is created; it needs ${u.required.join(' and ')}, and a ref is generated from the name if you leave it out. ` +
      `Returns the entry's ref.`,
    input_schema: jsonSchema(u.schema),
  })),
  {
    name: 'remove_entity',
    description:
      'Remove an entry. References to it are removed too: data flows to a removed component, and refs in threats, controls and boundaries.',
    input_schema: jsonSchema(RemoveEntity),
  },
];

export const MODEL_TOOL_NAMES = new Set(MODEL_TOOLS.map((t) => t.name));

function list(model: ThreatModel, c: Collection): Array<{ ref: string } & Record<string, unknown>> {
  const record = model as unknown as Record<string, Array<{ ref: string } & Record<string, unknown>> | undefined>;
  record[c] ??= [];
  return record[c];
}

function refsOf(model: ThreatModel, c: Collection): Set<string> {
  return new Set(list(model, c).map((e) => e.ref));
}

function newRef(model: ThreatModel, c: Collection, input: Record<string, unknown>): string {
  const existing = refsOf(model, c);
  if (c === 'data_flows') {
    return generateDataFlowRef(String(input.source), String(input.destination), (input.direction as Direction) ?? 'unidirectional', [...existing]);
  }
  const base = slugify(String(input.name ?? '')).slice(0, 80) || c.replace(/s$/, '');
  let candidate = base;
  for (let n = 2; existing.has(candidate); n++) candidate = `${base}-${n}`;
  return candidate;
}

/** Every ref an entry points at must exist. */
function checkReferences(model: ThreatModel): void {
  const missing: string[] = [];
  const check = (owner: string, field: string, values: string[] | undefined, valid: Set<string>) => {
    for (const v of values ?? []) if (!valid.has(v)) missing.push(`${owner}.${field}: ${v}`);
  };
  const components = refsOf(model, 'components');
  const assets = refsOf(model, 'assets');
  const flows = refsOf(model, 'data_flows');
  const threats = refsOf(model, 'threats');
  for (const f of model.data_flows ?? []) {
    check(f.ref, 'source', [f.source], components);
    check(f.ref, 'destination', [f.destination], components);
  }
  for (const c of model.components) check(c.ref, 'assets', c.assets, assets);
  for (const b of model.boundaries ?? []) check(b.ref, 'components', b.components, components);
  for (const t of model.threats ?? []) {
    check(t.ref, 'affected_components', t.affected_components, components);
    check(t.ref, 'affected_data_flows', t.affected_data_flows, flows);
    check(t.ref, 'affected_assets', t.affected_assets, assets);
  }
  for (const c of model.controls ?? []) {
    check(c.ref, 'mitigates', c.mitigates, threats);
    check(c.ref, 'implemented_in', c.implemented_in, components);
  }
  if (missing.length > 0) throw new ToolInputError(`Unknown refs: ${missing.slice(0, 20).join('; ')}`);
}

/** Full schema check through the same parser the editor uses. */
function checkSchema(model: ThreatModel): void {
  try {
    parseYaml(modelToYaml(model));
  } catch (err) {
    throw new ToolInputError(err instanceof Error ? err.message : 'The model is no longer valid');
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new ToolInputError(r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return r.data;
}

/** Apply `fields` to an entry; an empty string removes an optional text field. */
function assign(target: Record<string, unknown>, fields: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'ref' || v === undefined) continue;
    if (v === '' && k !== 'name') delete target[k];
    else target[k] = v;
  }
}

/**
 * Run a model tool against `draft` (mutated in place on success). Returns the
 * text result for Claude; throws ToolInputError for a rejected call.
 */
export function runModelTool(draft: ThreatModel, toolName: string, input: unknown): string {
  if (toolName === 'get_model') return modelToYaml(draft);

  const before = structuredClone(draft);
  try {
    const result = applyEdit(draft, toolName, input);
    checkReferences(draft);
    checkSchema(draft);
    return result;
  } catch (err) {
    // Roll back to the state before this call.
    for (const key of Object.keys(draft)) delete (draft as unknown as Record<string, unknown>)[key];
    Object.assign(draft, before);
    throw err;
  }
}

function applyEdit(draft: ThreatModel, toolName: string, input: unknown): string {
  if (toolName === 'set_model_info') {
    const fields = parse(SetModelInfo, input);
    assign(draft as unknown as Record<string, unknown>, fields);
    return 'Updated the model info.';
  }

  if (toolName === 'remove_entity') {
    const { collection, ref: target } = parse(RemoveEntity, input);
    const entries = list(draft, collection);
    const idx = entries.findIndex((e) => e.ref === target);
    if (idx < 0) throw new ToolInputError(`No ${collection} entry with ref ${target}`);
    entries.splice(idx, 1);
    pruneDanglingRefs(draft);
    return `Removed ${collection} ${target}.`;
  }

  const upsert = UPSERTS[toolName];
  if (!upsert) throw new ToolInputError(`Unknown tool ${toolName}`);
  const fields = parse(upsert.schema, input) as Record<string, unknown>;
  const entries = list(draft, upsert.collection);
  const existing = typeof fields.ref === 'string' ? entries.find((e) => e.ref === fields.ref) : undefined;

  if (existing) {
    assign(existing, fields);
    return `Updated ${upsert.collection} ${existing.ref}.`;
  }
  const missing = upsert.required.filter((k) => fields[k] === undefined || fields[k] === '');
  if (missing.length > 0) throw new ToolInputError(`A new entry needs ${missing.join(' and ')}`);
  const entryRef = typeof fields.ref === 'string' ? fields.ref : newRef(draft, upsert.collection, fields);
  const entry: { ref: string } & Record<string, unknown> = { ref: entryRef };
  assign(entry, fields);
  if (upsert.collection === 'data_flows' && !entry.direction) entry.direction = 'unidirectional';
  entries.push(entry);
  return `Created ${upsert.collection} ${entryRef}.`;
}
