import type { ErrorObject } from 'ajv';

/** Standalone validator for threat_model.schema.json (see scripts/generate-validator.mjs). */
declare const validate: ((data: unknown) => boolean) & { errors?: ErrorObject[] | null };
export default validate;
