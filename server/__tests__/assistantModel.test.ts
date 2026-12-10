import { describe, it, expect } from 'vitest';
import { parseYaml } from '../../src/utils/yaml/yamlParser';
import type { ThreatModel } from '../../src/types/threatModel';
import { applyProposal, changeStatus, diffModels, revertChanges } from '@shared/assistant/diff';
import { runModelTool, ToolInputError } from '../assistant/modelTools.ts';
import { placeNewComponents } from '../assistant/layout.ts';
import { MODEL_YAML } from './helpers.ts';

const base = (): ThreatModel => parseYaml(MODEL_YAML);

describe('assistant model tools', () => {
  it('creates entries with refs generated from names and links them', () => {
    const m = base();
    expect(runModelTool(m, 'upsert_component', { name: 'Orders DB', component_type: 'data_store' })).toBe('Created components orders-db.');
    expect(runModelTool(m, 'upsert_data_flow', { source: 'web', destination: 'orders-db', label: 'SQL' })).toBe(
      'Created data_flows web->orders-db.',
    );
    runModelTool(m, 'upsert_threat', { name: 'SQL injection', affected_components: ['orders-db'], affected_data_flows: ['web->orders-db'] });
    expect(m.threats?.[0]).toMatchObject({ ref: 'sql-injection', affected_components: ['orders-db'] });
    expect(m.data_flows?.[0].direction).toBe('unidirectional');
  });

  it('updates only the fields given, and clears text with an empty string', () => {
    const m = base();
    runModelTool(m, 'upsert_component', { ref: 'web', description: 'Front end' });
    expect(m.components[0]).toMatchObject({ ref: 'web', name: 'Web', component_type: 'internal', description: 'Front end', x: 0 });
    runModelTool(m, 'upsert_component', { ref: 'web', description: '' });
    expect(m.components[0].description).toBeUndefined();
  });

  it('rejects unknown refs and bad input, leaving the draft unchanged', () => {
    const m = base();
    const before = structuredClone(m);
    expect(() => runModelTool(m, 'upsert_data_flow', { source: 'web', destination: 'nowhere' })).toThrow(/Unknown refs: .*nowhere/);
    expect(() => runModelTool(m, 'upsert_component', { name: 'X' })).toThrow(ToolInputError);
    expect(() => runModelTool(m, 'upsert_component', { name: 'X', component_type: 'robot' })).toThrow(ToolInputError);
    expect(() => runModelTool(m, 'upsert_asset', { ref: 'bad ref!', name: 'X' })).toThrow(ToolInputError);
    expect(() => runModelTool(m, 'upsert_asset', { name: 'X', extra: 1 })).toThrow(ToolInputError);
    expect(m).toEqual(before);
  });

  it('removes an entry and the references to it', () => {
    const m = base();
    runModelTool(m, 'upsert_component', { name: 'API', component_type: 'internal' });
    runModelTool(m, 'upsert_data_flow', { source: 'web', destination: 'api' });
    runModelTool(m, 'upsert_control', { ref: 'c1', implemented_in: ['api'] });
    runModelTool(m, 'remove_entity', { collection: 'components', ref: 'api' });
    expect(m.components.map((c) => c.ref)).toEqual(['web']);
    expect(m.data_flows).toEqual([]);
    expect(m.controls?.[0].implemented_in).toEqual([]);
  });

  it('places new components below the diagram, or inside their boundary', () => {
    const m = base();
    m.boundaries = [{ ref: 'dmz', name: 'DMZ', components: ['web'], x: -40, y: -40, width: 220, height: 160 }];
    runModelTool(m, 'upsert_component', { name: 'Proxy', component_type: 'internal' });
    runModelTool(m, 'upsert_component', { name: 'Cache', component_type: 'internal' });
    runModelTool(m, 'upsert_boundary', { ref: 'dmz', components: ['web', 'cache'] });
    placeNewComponents(m);
    const [, proxy, cache] = m.components;
    expect(proxy.y).toBeGreaterThan(120); // below the boundary's bottom edge
    expect(cache.x).toBe(0);
    expect(cache.y).toBe(140);
    expect(m.boundaries[0].height).toBeGreaterThanOrEqual(140 + 80 + 40 + 40);
  });

  it('keeps coordinates Claude gives and grows fixed boundary boxes around them', () => {
    const m = base();
    m.boundaries = [{ ref: 'dmz', name: 'DMZ', components: ['web'], x: -40, y: -40, width: 220, height: 160 }];
    runModelTool(m, 'upsert_component', { name: 'Proxy', component_type: 'internal', x: -300, y: 0 });
    runModelTool(m, 'upsert_boundary', { ref: 'dmz', components: ['web', 'proxy'] });
    runModelTool(m, 'upsert_boundary', { name: 'Zone', x: 0, y: 500, width: 300, height: 200 });
    placeNewComponents(m);
    const proxy = m.components.find((c) => c.ref === 'proxy');
    expect([proxy?.x, proxy?.y]).toEqual([-300, 0]);
    expect(m.boundaries[0]).toMatchObject({ x: -340, y: -40, width: 520, height: 160 });
    expect(m.boundaries[1]).toMatchObject({ x: 0, y: 500, width: 300, height: 200 });
    expect(() => runModelTool(m, 'upsert_component', { ref: 'proxy', x: Number.NaN })).toThrow(ToolInputError);
    expect(() => runModelTool(m, 'upsert_boundary', { ref: 'zone', width: 0 })).toThrow(ToolInputError);
  });

  it('attaches flows to the facing sides and spreads flows that share a side', () => {
    const m = base();
    const at = (name: string, x: number, y: number) => runModelTool(m, 'upsert_component', { name, component_type: 'internal', x, y });
    at('Hub', 0, 400);
    at('East A', 400, 300);
    at('East B', 400, 500);
    at('South', 0, 700);
    const flow = (source: string, destination: string, extra = {}) => runModelTool(m, 'upsert_data_flow', { source, destination, ...extra });
    flow('hub', 'east-b');
    flow('hub', 'east-a');
    flow('hub', 'south');
    flow('south', 'east-b', { source_point: 'top-3', destination_point: 'left-1' });
    placeNewComponents(m);
    const points = (s: string, d: string) => {
      const f = m.data_flows?.find((x) => x.source === s && x.destination === d);
      return [f?.source_point, f?.destination_point];
    };
    expect(points('hub', 'east-a')).toEqual(['right-1', 'left-2']);
    expect(points('hub', 'east-b')).toEqual(['right-3', 'left-2']);
    expect(points('hub', 'south')).toEqual(['bottom-2', 'top-2']);
    expect(points('south', 'east-b')).toEqual(['top-3', 'left-1']); // Claude's choice is kept
  });

  it('re-picks points for flows on a component Claude moved', () => {
    const before = base();
    runModelTool(before, 'upsert_component', { name: 'Api', component_type: 'internal', x: 400, y: 0 });
    runModelTool(before, 'upsert_data_flow', { source: 'web', destination: 'api' });
    placeNewComponents(before);
    expect(before.data_flows?.at(-1)?.source_point).toBe('right-2');
    const after = structuredClone(before);
    runModelTool(after, 'upsert_component', { ref: 'api', x: 0, y: 400 });
    placeNewComponents(after, before);
    const f = after.data_flows?.at(-1);
    expect([f?.source_point, f?.destination_point]).toEqual(['bottom-2', 'top-2']);
  });
});

describe('model diffs', () => {
  it('reports added, changed and removed entries, ignoring layout', () => {
    const a = base();
    const b = structuredClone(a);
    b.components[0].x = 500; // layout only
    b.controls![0].name = 'Renamed';
    b.controls!.splice(1, 1);
    b.assets!.push({ ref: 'keys', name: 'Keys' });
    b.description = 'New scope';
    const keys = diffModels(a, b).map((c) => `${c.kind} ${c.key}`);
    expect(keys).toEqual(['changed model:', 'added assets:keys', 'changed controls:c1', 'removed controls:c2']);
  });

  it('reverts pending changes but skips ones the user edited since', () => {
    const b0 = base();
    const proposed = structuredClone(b0);
    runModelTool(proposed, 'upsert_component', { name: 'API', component_type: 'internal' });
    runModelTool(proposed, 'upsert_data_flow', { source: 'web', destination: 'api' });
    runModelTool(proposed, 'upsert_control', { ref: 'c1', name: 'Renamed', implemented_in: ['api'] });
    runModelTool(proposed, 'remove_entity', { collection: 'controls', ref: 'c2' });
    const changes = diffModels(b0, proposed);

    // The user then edits the API component's description.
    const current = structuredClone(proposed);
    current.components[1].description = 'mine';
    expect(changeStatus(changes.find((c) => c.key === 'components:api')!, b0, proposed, current)).toBe('edited');

    const { model, done: reverted, skipped } = revertChanges(current, b0, proposed, changes);
    expect(skipped).toEqual(['components:api']);
    expect(reverted).toEqual(expect.arrayContaining(['controls:c1', 'controls:c2', 'data_flows:web->api']));
    expect(model.components.map((c) => c.ref)).toEqual(['web', 'api']);
    expect(model.controls!.map((c) => c.ref)).toEqual(['c1', 'c2', 'c3']); // c2 back in place
    expect(model.controls![0].name).toBe('Control One');
    expect(model.data_flows).toEqual([]);
  });

  it('a revert of a removal restores its references once the referenced entry is back', () => {
    const b0 = base();
    b0.data_flows = [];
    runModelTool(b0, 'upsert_component', { ref: 'db', name: 'DB', component_type: 'data_store', description: 'x' });
    runModelTool(b0, 'upsert_data_flow', { source: 'web', destination: 'db' });
    const proposed = structuredClone(b0);
    runModelTool(proposed, 'remove_entity', { collection: 'components', ref: 'db' });
    const changes = diffModels(b0, proposed);
    expect(changes.map((c) => c.key).sort()).toEqual(['components:db', 'data_flows:web->db']);
    const { model } = revertChanges(proposed, b0, proposed, changes);
    expect(model.data_flows?.map((f) => f.ref)).toEqual(['web->db']);
  });

  it('applies a proposal onto the live model without overwriting edits made during the turn', () => {
    const from = base();
    from.boundaries = [{ ref: 'dmz', name: 'DMZ', components: ['web'], x: -40, y: -40, width: 220, height: 160 }];
    const to = structuredClone(from);
    runModelTool(to, 'upsert_control', { ref: 'c1', name: 'Proposed name' });
    runModelTool(to, 'upsert_control', { ref: 'c2', description: 'Proposed' });
    runModelTool(to, 'upsert_component', { name: 'Cache', component_type: 'internal' });
    runModelTool(to, 'upsert_boundary', { ref: 'dmz', components: ['web', 'cache'] });
    placeNewComponents(to);

    // Meanwhile the user renamed c1 and moved the web component.
    const live = structuredClone(from);
    live.controls![0].name = 'User name';
    live.components[0].x = 300;

    const { model, skipped } = applyProposal(live, from, to);
    expect(skipped).toEqual(['controls:c1']);
    expect(model.controls![0].name).toBe('User name');
    expect(model.controls![1].description).toBe('Proposed');
    expect(model.components.map((c) => [c.ref, c.x])).toEqual([['web', 300], ['cache', 0]]);
    expect(model.boundaries![0].height).toBe(to.boundaries![0].height); // grown to fit the new component
  });

  it('carries connection points picked for existing flows, unless the user set them during the turn', () => {
    const from = base();
    runModelTool(from, 'upsert_component', { name: 'Api', component_type: 'internal', x: 400, y: 0 });
    runModelTool(from, 'upsert_component', { name: 'Db', component_type: 'data_store', x: 0, y: 400 });
    runModelTool(from, 'upsert_data_flow', { source: 'web', destination: 'api' });
    runModelTool(from, 'upsert_data_flow', { source: 'web', destination: 'db' });
    const to = structuredClone(from);
    runModelTool(to, 'upsert_threat', { name: 'Something' });
    placeNewComponents(to, from);

    const live = structuredClone(from);
    live.data_flows![1].source_point = 'left-1'; // the user attached web->db by hand meanwhile

    const { model } = applyProposal(live, from, to);
    expect(model.data_flows!.map((f) => [f.ref, f.source_point, f.destination_point])).toEqual([
      ['web->api', 'right-2', 'left-2'],
      ['web->db', 'left-1', undefined],
    ]);
  });
});
