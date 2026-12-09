import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseYaml, modelToYaml, hasYamlComments } from '../yamlParser';
import { ITEM_KEY_ORDER, TOP_LEVEL_KEY_ORDER } from '../yaml/yamlFormatter';
import type { ThreatModel } from '../../types/threatModel';

const root = join(__dirname, '../../..');
const templateDir = join(root, 'public/templates');
const templates = readdirSync(templateDir).filter((f) => f.endsWith('.yaml'));

const base = (overrides: Partial<ThreatModel> = {}): ThreatModel => ({
  schema_version: '1.0',
  name: 'Test',
  components: [],
  ...overrides,
});

describe('modelToYaml', () => {
  it.each(templates)('round-trips %s to the same model', (file) => {
    const model = parseYaml(readFileSync(join(templateDir, file), 'utf8'));
    expect(parseYaml(modelToYaml(model))).toEqual(model);
  });

  it.each(templates)('stores %s in canonical form', (file) => {
    const content = readFileSync(join(templateDir, file), 'utf8');
    expect(modelToYaml(parseYaml(content))).toBe(content);
  });

  it('is stable: serializing the parsed output gives the same text', () => {
    const content = readFileSync(join(templateDir, templates[0]), 'utf8');
    const once = modelToYaml(parseYaml(content));
    expect(modelToYaml(parseYaml(once))).toBe(once);
  });

  it('lists every schema property in the key order', () => {
    const schema = JSON.parse(readFileSync(join(root, 'threat_model.schema.json'), 'utf8'));
    expect([...TOP_LEVEL_KEY_ORDER].sort()).toEqual(Object.keys(schema.properties).sort());
    const defs: Record<string, string> = {
      assets: 'asset', components: 'component', data_flows: 'dataFlow',
      boundaries: 'boundary', threats: 'threat', controls: 'control',
    };
    for (const [section, def] of Object.entries(defs)) {
      expect([...ITEM_KEY_ORDER[section]].sort()).toEqual(Object.keys(schema.definitions[def].properties).sort());
    }
  });

  it('orders keys canonically regardless of edit order', () => {
    const yaml = modelToYaml(base({
      components: [{ y: 2, x: 1, color: 'blue', component_type: 'internal', name: 'A', ref: 'a' } as never],
    }));
    expect(yaml).toContain('  - ref: a\n    name: A\n    component_type: internal\n    color: blue\n    x: 1\n    y: 2\n');
  });

  it('lays out sections with one blank line before each section and between items', () => {
    const yaml = modelToYaml(base({
      description: 'D',
      assets: [{ ref: 'a1', name: 'One' }, { ref: 'a2', name: 'Two' }],
    }));
    expect(yaml).toBe(
      "schema_version: '1.0'\nname: Test\ndescription: D\n\n" +
      'assets:\n  - ref: a1\n    name: One\n\n  - ref: a2\n    name: Two\n\n' +
      'components: []\n',
    );
  });

  it('drops undefined, null and empty array fields inside items', () => {
    const yaml = modelToYaml(base({
      threats: [{ ref: 't', name: 'T', affected_components: [], description: undefined, status: null as never }],
    }));
    expect(yaml).toContain('  - ref: t\n    name: T\n');
    expect(yaml).not.toMatch(/affected_components|description|status/);
  });

  it('keeps unknown keys after the known ones', () => {
    const yaml = modelToYaml(base({ components: [{ custom: 'x', ref: 'a', name: 'A', component_type: 'internal' } as never] }));
    expect(yaml).toContain('    component_type: internal\n    custom: x\n');
  });

  it('writes multi-line text as block scalars that survive a round trip', () => {
    const model = base({ description: 'line 1\n\nline 3', assets: [{ ref: 'a', name: 'A', description: 'x\ny' }] });
    expect(parseYaml(modelToYaml(model))).toEqual(model);
  });

  it('quotes values that would otherwise change meaning', () => {
    const model = base({ assets: [{ ref: 'a', name: 'key: value # not a comment' }, { ref: 'b', name: '123' }] });
    expect(parseYaml(modelToYaml(model))).toEqual(model);
  });
});

describe('hasYamlComments', () => {
  it('finds full-line and trailing comments', () => {
    expect(hasYamlComments('# header\nname: x\n')).toBe(true);
    expect(hasYamlComments('name: x\n  # indented\n')).toBe(true);
    expect(hasYamlComments('name: x # trailing\n')).toBe(true);
  });

  it('ignores # inside quoted strings and block scalars', () => {
    expect(hasYamlComments('name: "a # b"\nother: \'c # d\'\n')).toBe(false);
    expect(hasYamlComments('description: |\n  # heading in text\n  more\nname: x\n')).toBe(false);
    expect(hasYamlComments('assets:\n  - description: |\n      # text\n    name: x\n')).toBe(false);
  });

  it('notices a comment after a block scalar ends', () => {
    expect(hasYamlComments('description: |\n  text\n# real comment\nname: x\n')).toBe(true);
  });

  it('ignores # without a preceding space', () => {
    expect(hasYamlComments('name: C#\nlink: https://x.test/#anchor\n')).toBe(false);
  });

  it('finds no comments in generated YAML', () => {
    const content = readFileSync(join(templateDir, templates[0]), 'utf8');
    expect(hasYamlComments(content)).toBe(false);
  });
});
