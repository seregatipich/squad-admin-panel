import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, describe, expect, it } from 'vitest';
import alertRulesRoutes from '../src/routes/alert-rules.js';

/**
 * The per-type config checks of POST/PUT /api/v1/alert-rules must mirror what
 * worker-log-ingest accepts (`apps/workers/src/log-ingest/alerts/store.ts`):
 * a stored rule the worker's schema rejects is skipped and silently never
 * fires. The database stub answers the PUT's type lookup and fails the test
 * if a write is attempted, so every case here must be refused before storage.
 */
async function buildApp(storedType = 'unusual_activity'): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ type: storedType }] }) }),
    }),
    insert: () => {
      throw new Error('an invalid rule must not be inserted');
    },
    update: () => {
      throw new Error('an invalid rule must not be updated');
    },
  };
  app.decorate('db', db as never);
  await app.register(alertRulesRoutes);
  await app.ready();
  return app;
}

describe('alert-rules per-type config validation', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it.each([0, -5, 1441, '5'])(
    'rejects an unusual_activity windowMinutes of %j on create',
    async (windowMinutes) => {
      app = await buildApp();
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/alert-rules',
        payload: {
          name: 'Burst',
          type: 'unusual_activity',
          config: { windowMinutes, connectThreshold: 10 },
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).toContain('windowMinutes');
    },
  );

  it('rejects an unusual_activity windowMinutes of 0 on update', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/alert-rules/${uuidv7()}`,
      payload: { config: { windowMinutes: 0, connectThreshold: 10 } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'invalid_config',
      issues: [{ path: ['config', 'windowMinutes'] }],
    });
  });

  it('rejects a negative custom threshold on update', async () => {
    app = await buildApp('custom');
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/alert-rules/${uuidv7()}`,
      payload: { config: { eventKind: 'rcon.disconnected', threshold: -1 } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: 'invalid_config',
      issues: [{ path: ['config', 'threshold'] }],
    });
  });
});
