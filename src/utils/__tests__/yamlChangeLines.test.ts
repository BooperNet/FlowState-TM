import { describe, it, expect } from 'vitest';
import { yamlChangeLines } from '../yamlChangeLines';

const YAML = `schema_version: '1.0'
name: Shop
description: |
  Multi
  line

components:
  - ref: web
    name: Web

  - ref: db
    name: DB

controls:
  - ref: web
    name: Same ref, other collection
`;

describe('yamlChangeLines', () => {
  it('maps an entry to its lines, without the blank line after it', () => {
    const lines = yamlChangeLines(YAML, new Map([['components:web', 'added']]));
    expect([...lines.keys()]).toEqual([7, 8]);
  });

  it('keeps collections apart and marks model fields', () => {
    const lines = yamlChangeLines(YAML, new Map([['controls:web', 'changed'], ['model:', 'changed']]));
    expect([...lines.entries()]).toEqual([
      [1, 'changed'],
      [2, 'changed'],
      [3, 'changed'],
      [4, 'changed'],
      [14, 'changed'],
      [15, 'changed'],
    ]);
  });
});
