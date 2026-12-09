import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
// @ts-expect-error -- plain JS build script without types
import { generateValidator, OUTPUT } from '../../scripts/generate-validator.mjs';
import validate from '../../src/utils/yaml/threatModelValidator.generated.js';

describe('precompiled schema validator', () => {
  it('matches threat_model.schema.json (run `npm run generate:validator` after editing the schema)', () => {
    expect(readFileSync(OUTPUT, 'utf8')).toBe(generateValidator());
  });

  it('validates', () => {
    expect(validate({ schema_version: '1.0', name: 'X', components: [] })).toBe(true);
    expect(validate({ name: 42 })).toBe(false);
    expect(validate.errors?.length).toBeGreaterThan(0);
  });
});
