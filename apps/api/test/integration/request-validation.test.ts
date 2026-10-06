import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM_ID = 76561198000004242n;

let h: IntegrationHarness;
let cookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, withOpenApi: true });
  cookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h.cleanup();
});

interface ValidationEnvelope {
  statusCode: number;
  code: string;
  error: string;
  message: string;
}

describe('request validation envelope (zod schemas behind fastify-type-provider-zod)', () => {
  it('rejects a malformed path parameter with the stock 400 envelope', async () => {
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/not-a-uuid',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(400);
    const body = resp.json<ValidationEnvelope>();
    expect(Object.keys(body).sort()).toEqual(['code', 'error', 'message', 'statusCode']);
    expect(body.statusCode).toBe(400);
    expect(body.code).toBe('FST_ERR_VALIDATION');
    expect(body.error).toBe('Bad Request');
    expect(body.message.startsWith('params/id ')).toBe(true);
  });

  it('accepts any 8-4-4-4-12 hex id, as the zod 3 uuid() validator did', async () => {
    const resp = await h.app.inject({
      method: 'GET',
      url: '/api/v1/servers/00000000-0000-0000-0000-000000000001',
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(404);
  });

  it('rejects an unknown body key on a strict schema and names the key path', async () => {
    const resp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/servers',
      headers: { cookie },
      payload: { not_a_field: true },
    });
    expect(resp.statusCode).toBe(400);
    const body = resp.json<ValidationEnvelope>();
    expect(body.code).toBe('FST_ERR_VALIDATION');
    expect(body.message.startsWith('body/')).toBe(true);
  });
});

describe('OpenAPI document generated from the zod route schemas', () => {
  interface OpenApiDocument {
    paths: Record<string, Record<string, unknown>>;
  }

  it('converts every registered route schema without an unrepresentable-type error', () => {
    const document = h.app.swagger() as unknown as OpenApiDocument;
    expect(Object.keys(document.paths).length).toBeGreaterThan(100);
  });

  it('documents uuid path parameters with format uuid', () => {
    const document = h.app.swagger() as unknown as OpenApiDocument;
    const operation = document.paths['/api/v1/servers/{id}']?.patch as {
      parameters: Array<{ name: string; schema: { format?: string } }>;
    };
    const idParameter = operation.parameters.find((parameter) => parameter.name === 'id');
    expect(idParameter?.schema.format).toBe('uuid');
  });

  it('documents a strict request body as closed to extra properties', () => {
    const document = h.app.swagger() as unknown as OpenApiDocument;
    const operation = document.paths['/api/v1/servers']?.post as {
      requestBody: {
        content: { 'application/json': { schema: { additionalProperties?: boolean } } };
      };
    };
    expect(operation.requestBody.content['application/json'].schema.additionalProperties).toBe(
      false,
    );
  });
});
