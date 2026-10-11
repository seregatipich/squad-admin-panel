import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  JsonBoundaryError,
  lenientOptional,
  parseJson,
  parseResponseJson,
} from '../src/json-boundary.js';

const userSchema = z.object({ id: z.string().min(1), tags: z.array(z.string()).optional() });

function failureOf(run: () => unknown): JsonBoundaryError {
  try {
    run();
  } catch (error) {
    if (error instanceof JsonBoundaryError) return error;
    throw error;
  }
  throw new Error('expected the call to throw a JsonBoundaryError');
}

describe('parseJson', () => {
  it('returns the validated payload', () => {
    expect(parseJson(userSchema, '{"id":"7","extra":true}', 'test source')).toEqual({ id: '7' });
  });

  it('rejects text that is not JSON', () => {
    const failure = failureOf(() => parseJson(userSchema, '<html>502</html>', 'test source'));
    expect(failure).toMatchObject({
      name: 'JsonBoundaryError',
      source: 'test source',
      failure: 'invalid_json',
    });
  });

  it('rejects JSON of the wrong shape and names the failing paths without echoing values', () => {
    const failure = failureOf(() =>
      parseJson(userSchema, '{"id":"","tags":["secret-a",5]}', 'test source'),
    );
    expect(failure.failure).toBe('schema_mismatch');
    expect(failure.message).toContain('test source');
    expect(failure.message).toContain('id:');
    expect(failure.message).toContain('tags.1:');
    expect(failure.message).not.toContain('secret-a');
  });

  it('rejects a JSON null that a bare cast would have trusted', () => {
    const failure = failureOf(() => parseJson(userSchema, 'null', 'test source'));
    expect(failure.failure).toBe('schema_mismatch');
    expect(failure.message).toContain('<root>');
  });
});

describe('parseResponseJson', () => {
  it('returns the validated body of a response', async () => {
    const response = new Response(JSON.stringify({ id: 'abc' }));
    await expect(parseResponseJson(userSchema, response, 'test source')).resolves.toEqual({
      id: 'abc',
    });
  });

  it('rejects a body that is not JSON', async () => {
    const response = new Response('Bad gateway', { status: 502 });
    await expect(parseResponseJson(userSchema, response, 'test source')).rejects.toMatchObject({
      name: 'JsonBoundaryError',
      failure: 'invalid_json',
    });
  });

  it('rejects a body of the wrong shape', async () => {
    const response = new Response(JSON.stringify({ id: 12 }));
    await expect(parseResponseJson(userSchema, response, 'test source')).rejects.toMatchObject({
      name: 'JsonBoundaryError',
      failure: 'schema_mismatch',
    });
  });
});

describe('lenientOptional', () => {
  const schema = z.object({ name: lenientOptional(z.string()) });

  it('keeps a well-formed value', () => {
    expect(schema.parse({ name: 'alpha' })).toEqual({ name: 'alpha' });
  });

  it('reads a missing field and a field of the wrong type as undefined', () => {
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ name: 42 })).toEqual({ name: undefined });
  });
});
