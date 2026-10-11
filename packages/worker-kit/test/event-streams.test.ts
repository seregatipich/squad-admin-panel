import { describe, expect, it } from 'vitest';
import { parseStreamEnvelope } from '../src/event-streams.js';

const ENVELOPE = {
  event_id: '11111111-1111-1111-1111-111111111111',
  version: 1,
  type: 'server.crashed',
  server_id: null,
  ts: '2026-07-14T00:00:00.000Z',
  actor: null,
  correlation_id: null,
  payload: { pid: null, reason: 'test', exit_code: 1 },
};

describe('parseStreamEnvelope', () => {
  it('parses a valid envelope field pair', () => {
    const parsed = parseStreamEnvelope(['envelope', JSON.stringify(ENVELOPE)]);
    expect(parsed?.event_id).toBe(ENVELOPE.event_id);
  });

  it('returns null when the envelope field is missing', () => {
    expect(parseStreamEnvelope(['other', 'value'])).toBeNull();
  });

  it('returns null on invalid JSON', () => {
    expect(parseStreamEnvelope(['envelope', '{not json'])).toBeNull();
  });

  it('returns null when the JSON does not match the envelope schema', () => {
    expect(parseStreamEnvelope(['envelope', JSON.stringify({ foo: 'bar' })])).toBeNull();
  });
});
