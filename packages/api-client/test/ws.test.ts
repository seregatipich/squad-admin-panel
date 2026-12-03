import { describe, expect, it } from 'vitest';
import { isWsServerFrame, WS_CLOSE } from '../src/ws.js';

describe('isWsServerFrame', () => {
  it('accepts every frame type the backend sends', () => {
    for (const type of [
      'event',
      'subscribed',
      'unsubscribed',
      'resync_required',
      'alert',
      'job',
      'error',
    ]) {
      expect(isWsServerFrame({ type })).toBe(true);
    }
  });

  it('refuses an unknown type, a non-string type and non-objects', () => {
    expect(isWsServerFrame({ type: 'ping' })).toBe(false);
    expect(isWsServerFrame({ type: 5 })).toBe(false);
    expect(isWsServerFrame({})).toBe(false);
    expect(isWsServerFrame(null)).toBe(false);
    expect(isWsServerFrame('event')).toBe(false);
  });
});

describe('WS_CLOSE', () => {
  it('names the close codes the backend uses', () => {
    expect(WS_CLOSE).toEqual({ rightsChanged: 4001, revoked: 4003, tooSlow: 4008 });
  });
});
