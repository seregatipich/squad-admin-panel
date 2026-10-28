/**
 * Minimal JSON Schema (draft 2020-12) validator for the remediation state file.
 *
 * Supports only the keywords `docs/development/remediation/tasks.schema.json` uses:
 * `type`, `const`, `enum`, `required`, `properties`, `additionalProperties` (boolean or schema),
 * `items`, `minItems`, `minLength`, `minimum`, `pattern`, `oneOf` and local `$ref` (`#/$defs/...`).
 * Any other keyword makes validation fail loudly, so the schema cannot silently grow past
 * what is checked. Written by hand to avoid a new dependency (plan.md H01).
 */

/** A JSON Schema document or subschema. */
export type JsonSchema = { [keyword: string]: unknown };

const SUPPORTED_KEYWORDS = new Set([
  '$schema',
  '$id',
  '$defs',
  '$ref',
  'title',
  'description',
  'type',
  'const',
  'enum',
  'required',
  'properties',
  'additionalProperties',
  'items',
  'minItems',
  'minLength',
  'minimum',
  'pattern',
  'oneOf',
]);

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  const actual = typeOf(value);
  return actual === type || (type === 'number' && actual === 'integer');
}

function resolveRef(root: JsonSchema, ref: string): JsonSchema {
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}`);
  let target: unknown = root;
  for (const segment of ref.slice(2).split('/')) {
    target = (target as JsonSchema | undefined)?.[segment];
  }
  if (typeof target !== 'object' || target === null) throw new Error(`unresolved $ref ${ref}`);
  return target as JsonSchema;
}

function validateObject(
  root: JsonSchema,
  schema: JsonSchema,
  value: Record<string, unknown>,
  at: string,
): string[] {
  const errors: string[] = [];
  for (const key of (schema.required as string[] | undefined) ?? []) {
    if (!(key in value)) errors.push(`${at}: missing required property "${key}"`);
  }
  const properties = (schema.properties as Record<string, JsonSchema> | undefined) ?? {};
  for (const [key, item] of Object.entries(value)) {
    const propertySchema = properties[key];
    if (propertySchema) {
      errors.push(...validateNode(root, propertySchema, item, `${at}/${key}`));
    } else if (schema.additionalProperties === false) {
      errors.push(`${at}: unknown property "${key}"`);
    } else if (
      typeof schema.additionalProperties === 'object' &&
      schema.additionalProperties !== null
    ) {
      errors.push(
        ...validateNode(root, schema.additionalProperties as JsonSchema, item, `${at}/${key}`),
      );
    }
  }
  return errors;
}

function validateNode(root: JsonSchema, schema: JsonSchema, value: unknown, at: string): string[] {
  const unsupported = Object.keys(schema).filter((keyword) => !SUPPORTED_KEYWORDS.has(keyword));
  if (unsupported.length > 0)
    throw new Error(`unsupported schema keyword(s) at ${at}: ${unsupported.join(', ')}`);
  if (typeof schema.$ref === 'string')
    return validateNode(root, resolveRef(root, schema.$ref), value, at);
  if (Array.isArray(schema.oneOf)) {
    const matching = schema.oneOf.filter(
      (option) => validateNode(root, option as JsonSchema, value, at).length === 0,
    ).length;
    return matching === 1
      ? []
      : [`${at}: must match exactly one schema in oneOf (matched ${matching})`];
  }
  if ('const' in schema && value !== schema.const)
    return [`${at}: must equal ${JSON.stringify(schema.const)}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return [`${at}: must be one of ${schema.enum.join(', ')}`];
  }
  if (typeof schema.type === 'string' && !matchesType(value, schema.type)) {
    return [`${at}: must be ${schema.type}, got ${typeOf(value)}`];
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      return [`${at}: must have at least ${schema.minLength} characters`];
    }
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) {
      return [`${at}: must match ${schema.pattern}`];
    }
  }
  if (typeof value === 'number' && typeof schema.minimum === 'number' && value < schema.minimum) {
    return [`${at}: must be >= ${schema.minimum}`];
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      return [`${at}: must have at least ${schema.minItems} items`];
    }
    const itemSchema = schema.items as JsonSchema | undefined;
    return itemSchema
      ? value.flatMap((item, index) => validateNode(root, itemSchema, item, `${at}/${index}`))
      : [];
  }
  if (typeOf(value) === 'object')
    return validateObject(root, schema, value as Record<string, unknown>, at);
  return [];
}

/**
 * Validates `value` against `schema`.
 *
 * @param schema - Root schema; `$ref` values resolve against it.
 * @param value - Parsed JSON to check.
 * @returns One message per violation, each prefixed with the JSON pointer of the offending value
 *   (the root is `""`, so a task status error reads `/tasks/0/status: ...`). Empty when valid.
 * @throws Error when the schema uses a keyword this validator does not implement.
 */
export function validateJsonSchema(schema: JsonSchema, value: unknown): string[] {
  return validateNode(schema, schema, value, '');
}
