/**
 * Entity-level diffs between two threat models, keyed by `ref`. The assistant
 * proposes a whole model; the editor highlights what differs from the model it
 * had before (the base) and can revert single changes.
 */
import type { ThreatModel } from '../../src/types/threatModel';

export const COLLECTIONS = ['assets', 'components', 'data_flows', 'boundaries', 'threats', 'controls'] as const;
export type Collection = (typeof COLLECTIONS)[number];

/** Model-level fields (name, description, participants) use this pseudo-collection. */
export type ChangeTarget = Collection | 'model';

export type ChangeKind = 'added' | 'changed' | 'removed';

export interface EntityChange {
  /** `${target}:${ref}`; the model-level change uses `model:`. */
  key: string;
  target: ChangeTarget;
  ref: string;
  kind: ChangeKind;
  /** Fields that differ, for `changed`. */
  fields: string[];
  /** Human label: the entity name (or data-flow label/ref). */
  label: string;
}

/**
 * Where a proposed change stands against the live model:
 * - `pending`: the live entity is still exactly what was proposed
 * - `edited`: the user changed it since; reverting would lose their edit
 * - `resolved`: it is back to the base (undone or reverted elsewhere)
 */
export type ChangeStatus = 'pending' | 'edited' | 'resolved';

type Entity = { ref: string } & Record<string, unknown>;

const MODEL_FIELDS = ['name', 'description', 'participants'] as const;

/** Canvas geometry: moving things around is not a content change. */
const LAYOUT_FIELDS = new Set(['x', 'y', 'width', 'height', 'source_point', 'destination_point']);

export const changeKey = (target: ChangeTarget, ref: string): string => `${target}:${ref}`;

function entities(model: ThreatModel | null | undefined, c: Collection): Entity[] {
  return ((model?.[c] as Entity[] | undefined) ?? []) as Entity[];
}

function byRef(model: ThreatModel | null | undefined, c: Collection): Map<string, Entity> {
  return new Map(entities(model, c).map((e) => [e.ref, e]));
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isEmpty(a) && isEmpty(b)) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Content fields that differ between two versions of an entity. */
function changedFields(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => k !== 'ref' && !LAYOUT_FIELDS.has(k) && !sameValue(a[k], b[k])).sort();
}

function sameContent(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined): boolean {
  if (!a || !b) return a === b;
  return changedFields(a, b).length === 0;
}

function modelFields(m: ThreatModel | null | undefined): Record<string, unknown> {
  return { name: m?.name, description: m?.description, participants: m?.participants };
}

function labelOf(c: Collection, e: Entity): string {
  if (c === 'data_flows') return (typeof e.label === 'string' && e.label) || `${String(e.source)} → ${String(e.destination)}`;
  return typeof e.name === 'string' && e.name ? e.name : e.ref;
}

export function diffModels(base: ThreatModel, proposed: ThreatModel): EntityChange[] {
  const changes: EntityChange[] = [];
  const mf = changedFields(modelFields(base), modelFields(proposed));
  if (mf.length > 0) {
    changes.push({ key: changeKey('model', ''), target: 'model', ref: '', kind: 'changed', fields: mf, label: proposed.name || 'Model' });
  }
  for (const c of COLLECTIONS) {
    const before = byRef(base, c);
    const after = byRef(proposed, c);
    for (const [ref, e] of after) {
      const old = before.get(ref);
      if (!old) {
        changes.push({ key: changeKey(c, ref), target: c, ref, kind: 'added', fields: [], label: labelOf(c, e) });
      } else {
        const fields = changedFields(old, e);
        if (fields.length > 0) changes.push({ key: changeKey(c, ref), target: c, ref, kind: 'changed', fields, label: labelOf(c, e) });
      }
    }
    for (const [ref, e] of before) {
      if (!after.has(ref)) changes.push({ key: changeKey(c, ref), target: c, ref, kind: 'removed', fields: [], label: labelOf(c, e) });
    }
  }
  return changes;
}

function stateOf(model: ThreatModel | null | undefined, change: EntityChange): Record<string, unknown> | undefined {
  if (change.target === 'model') return modelFields(model);
  return byRef(model, change.target).get(change.ref);
}

export function changeStatus(change: EntityChange, base: ThreatModel, proposed: ThreatModel, current: ThreatModel | null): ChangeStatus {
  const now = stateOf(current, change);
  if (sameContent(now, stateOf(proposed, change))) return 'pending';
  if (sameContent(now, stateOf(base, change))) return 'resolved';
  return 'edited';
}

/**
 * Drop references to entities that no longer exist: data flows whose
 * endpoints are gone, and dangling refs in every ref list. Mutates `model`.
 */
export function pruneDanglingRefs(model: ThreatModel): void {
  const has = (c: Collection) => new Set(entities(model, c).map((e) => e.ref));
  const components = has('components');
  if (model.data_flows) {
    model.data_flows = model.data_flows.filter((f) => components.has(f.source) && components.has(f.destination));
  }
  const assets = has('assets');
  const flows = has('data_flows');
  const threats = has('threats');
  const keep = (list: string[] | undefined, valid: Set<string>) => list?.filter((r) => valid.has(r));
  for (const comp of model.components ?? []) if (comp.assets) comp.assets = keep(comp.assets, assets);
  for (const b of model.boundaries ?? []) if (b.components) b.components = keep(b.components, components);
  for (const t of model.threats ?? []) {
    if (t.affected_components) t.affected_components = keep(t.affected_components, components);
    if (t.affected_data_flows) t.affected_data_flows = keep(t.affected_data_flows, flows);
    if (t.affected_assets) t.affected_assets = keep(t.affected_assets, assets);
  }
  for (const ctl of model.controls ?? []) {
    if (ctl.mitigates) ctl.mitigates = keep(ctl.mitigates, threats);
    if (ctl.implemented_in) ctl.implemented_in = keep(ctl.implemented_in, components);
  }
}

export interface TransitionResult {
  model: ThreatModel;
  /** Keys now in the target state. */
  done: string[];
  /** Keys left alone because the live entry matches neither side (the user edited it). */
  skipped: string[];
}

function layoutOf(e: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(e ?? {}).filter(([k]) => LAYOUT_FIELDS.has(k)));
}

/**
 * Move the given changes in `current` from their `expected` state to their
 * `target` state. An entry that matches neither (the user edited it) is
 * skipped, so a user's edit is never overwritten. Geometry follows the target
 * unless the user moved the entry. Re-added entries return at the target's position.
 */
export function transition(
  current: ThreatModel,
  expected: ThreatModel,
  target: ThreatModel,
  changes: EntityChange[],
): TransitionResult {
  const model = structuredClone(current);
  const done: string[] = [];
  const skipped: string[] = [];

  for (const change of changes) {
    const now = stateOf(current, change);
    if (sameContent(now, stateOf(target, change))) {
      done.push(change.key);
      continue;
    }
    if (!sameContent(now, stateOf(expected, change))) {
      skipped.push(change.key);
      continue;
    }
    done.push(change.key);
    if (change.target === 'model') {
      for (const f of MODEL_FIELDS) {
        const v = target[f];
        if (v === undefined) delete model[f];
        else (model as unknown as Record<string, unknown>)[f] = structuredClone(v);
      }
      continue;
    }
    const c = change.target;
    const list = entities(model, c);
    const want = byRef(target, c).get(change.ref);
    const idx = list.findIndex((e) => e.ref === change.ref);
    if (!want) {
      if (idx >= 0) list.splice(idx, 1);
    } else if (idx >= 0) {
      const moved = JSON.stringify(layoutOf(list[idx])) !== JSON.stringify(layoutOf(byRef(expected, c).get(change.ref)));
      const content = Object.fromEntries(Object.entries(structuredClone(want)).filter(([k]) => !LAYOUT_FIELDS.has(k)));
      list[idx] = { ...content, ...(moved ? layoutOf(list[idx]) : layoutOf(want)), ref: change.ref };
    } else {
      const targetIdx = entities(target, c).findIndex((e) => e.ref === change.ref);
      list.splice(Math.min(targetIdx, list.length), 0, structuredClone(want));
    }
    (model as unknown as Record<string, unknown>)[c] = list;
  }
  pruneDanglingRefs(model);
  return { model, done, skipped };
}

/** Put pending changes back to the base version. */
export function revertChanges(current: ThreatModel, base: ThreatModel, proposed: ThreatModel, changes: EntityChange[]): TransitionResult {
  return transition(current, proposed, base, changes);
}

/**
 * Apply a proposal made from `from` (the model when the turn started) onto
 * the live model, keeping anything the user changed during the turn. Also
 * carries over geometry-only changes (a boundary grown to fit a new component,
 * connection points picked for a flow) for entries the user didn't change.
 */
export function applyProposal(current: ThreatModel, from: ThreatModel, to: ThreatModel): TransitionResult {
  const result = transition(current, from, to, diffModels(from, to));
  for (const c of ['components', 'boundaries', 'data_flows'] as const) {
    const before = byRef(from, c);
    const after = byRef(to, c);
    for (const e of entities(result.model, c)) {
      const was = layoutOf(before.get(e.ref));
      const next = after.get(e.ref);
      if (!next || !before.has(e.ref)) continue;
      if (JSON.stringify(layoutOf(e)) === JSON.stringify(was)) Object.assign(e, layoutOf(next));
    }
  }
  return result;
}
