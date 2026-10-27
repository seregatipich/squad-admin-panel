import { describe, expect, it } from 'vitest';
import { routeHandlerSource } from './helpers/route-handler-source.js';

const EMITS = /diag\.emit\(/;

const startFile = `
  fast.post(
    '/api/v1/servers/:id/start',
    { schema: {} },
    async (req) => {
      await req.diag.emit({ kind: 'server.start.done' });
    },
  );
`;

const stopFile = `
  fast.post(
    '/api/v1/servers/:id/stop',
    { schema: {} },
    async () => {
      return { ok: true };
    },
  );
`;

describe('routeHandlerSource', () => {
  it('returns only the handler of the requested route, not its module', () => {
    const files = [startFile, stopFile];

    expect(routeHandlerSource(files, 'POST', '/api/v1/servers/:id/start')).toMatch(EMITS);
    // The module as a whole emits, but this handler does not: the guard must see that.
    expect(routeHandlerSource(files, 'POST', '/api/v1/servers/:id/stop')).not.toMatch(EMITS);
  });

  it('stops at the next registration within one file', () => {
    const file = `${startFile}\n${stopFile}`;

    expect(routeHandlerSource([file], 'POST', '/api/v1/servers/:id/stop')).not.toMatch(EMITS);
    expect(routeHandlerSource([file], 'POST', '/api/v1/servers/:id/start')).not.toContain('/stop');
  });

  it('tells methods on the same path apart', () => {
    const file = `
  fast.get(
    '/api/v1/servers/:id',
    async () => ({ ok: true }),
  );
  fast.delete(
    '/api/v1/servers/:id',
    async (req) => { await req.diag.emit({ kind: 'server.soft_delete.done' }); },
  );
`;

    expect(routeHandlerSource([file], 'GET', '/api/v1/servers/:id')).not.toMatch(EMITS);
    expect(routeHandlerSource([file], 'DELETE', '/api/v1/servers/:id')).toMatch(EMITS);
  });

  it('returns null for a route no file registers', () => {
    expect(routeHandlerSource([startFile], 'POST', '/api/v1/servers/:id/reboot')).toBeNull();
  });
});
