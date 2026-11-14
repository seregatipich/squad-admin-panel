import { LOG_SOURCE_ERROR_REASONS, LOG_SOURCE_STALE_AFTER_MS } from '@squad/shared-config';
import type { LogSourceStatus } from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import {
  deriveLogSourceSummary,
  type LogSourceFacts,
} from '../src/lib/servers/log-source-summary.js';

// #175: the state of an external server's SquadGame.log feed, one row per precedence rule.

const NOW = Date.parse('2026-10-27T12:00:00Z');
const AGO = (ms: number) => new Date(NOW - ms).toISOString();

function status(overrides: Partial<LogSourceStatus> = {}): LogSourceStatus {
  return { state: 'connected', ts: AGO(1_000), last_line_at: AGO(1_000), lines: 10, ...overrides };
}

function facts(overrides: Partial<LogSourceFacts> = {}): LogSourceFacts {
  return {
    runtime: 'external',
    source: { enabled: true },
    status: status(),
    playerCount: 40,
    now: NOW,
    ...overrides,
  };
}

const state = (overrides: Partial<LogSourceFacts>) =>
  deriveLogSourceSummary(facts(overrides))?.state;

describe('deriveLogSourceSummary', () => {
  it('is null for a panel-hosted server, whatever else is set', () => {
    expect(deriveLogSourceSummary(facts({ runtime: 'container' }))).toBeNull();
    expect(deriveLogSourceSummary(facts({ runtime: null, source: null }))).toBeNull();
  });

  it('is not_configured without a source row, even when a status key is left over', () => {
    expect(state({ source: null })).toBe('not_configured');
    expect(state({ source: null, status: null })).toBe('not_configured');
  });

  it('is disabled for a disabled source, even with a leftover status key', () => {
    expect(state({ source: { enabled: false } })).toBe('disabled');
  });

  it('is no_report when the source is enabled and the worker wrote no status', () => {
    expect(state({ status: null })).toBe('no_report');
  });

  it('is error for the error state and keeps the reason', () => {
    const summary = deriveLogSourceSummary(
      facts({
        status: status({ state: 'error', error: LOG_SOURCE_ERROR_REASONS.authFailed }),
      }),
    );
    expect(summary).toEqual({
      state: 'error',
      last_line_at: AGO(1_000),
      error: LOG_SOURCE_ERROR_REASONS.authFailed,
    });
  });

  it('is error for connecting with a reason, as workers before #175 reported a failing source', () => {
    expect(state({ status: status({ state: 'connecting', error: 'connection closed' }) })).toBe(
      'error',
    );
  });

  it('is connecting without a reason', () => {
    expect(state({ status: status({ state: 'connecting', error: null }) })).toBe('connecting');
    expect(state({ status: status({ state: 'connecting' }) })).toBe('connecting');
  });

  it.each([
    'connect ECONNREFUSED 203.0.113.5:22',
    'getaddrinfo ENOTFOUND game-host.example',
    'host key changed: expected SHA256:abc, got SHA256:def',
    'x'.repeat(500),
  ])('replaces the unknown error text %j with the generic reason', (raw) => {
    const summary = deriveLogSourceSummary(
      facts({ status: status({ state: 'error', error: raw }) }),
    );
    expect(summary).toMatchObject({ state: 'error', error: LOG_SOURCE_ERROR_REASONS.unknown });
  });

  it('keeps every known reason unchanged and reports none for an error without text', () => {
    for (const reason of Object.values(LOG_SOURCE_ERROR_REASONS)) {
      const summary = deriveLogSourceSummary(
        facts({ status: status({ state: 'error', error: reason }) }),
      );
      expect(summary?.error).toBe(reason);
    }
    const bare = deriveLogSourceSummary(facts({ status: status({ state: 'error', error: null }) }));
    expect(bare).toMatchObject({ state: 'error', error: null });
  });

  describe('stale versus connected', () => {
    const quietFor = (ms: number, playerCount: number | null) =>
      state({ status: status({ last_line_at: AGO(ms) }), playerCount });

    it('is connected exactly at the threshold and stale just over it, with players online', () => {
      expect(quietFor(LOG_SOURCE_STALE_AFTER_MS, 1)).toBe('connected');
      expect(quietFor(LOG_SOURCE_STALE_AFTER_MS + 1, 1)).toBe('stale');
    });

    it('is connected for a quiet feed on an empty server or an unknown player count', () => {
      for (const playerCount of [0, null]) {
        expect(quietFor(LOG_SOURCE_STALE_AFTER_MS * 10, playerCount)).toBe('connected');
      }
    });

    it('is stale when players are online and the source never delivered a line', () => {
      expect(state({ status: status({ last_line_at: null }), playerCount: 5 })).toBe('stale');
      expect(state({ status: status({ last_line_at: 'not a date' }), playerCount: 5 })).toBe(
        'stale',
      );
    });

    it('is connected while lines are fresh', () => {
      expect(quietFor(1_000, 80)).toBe('connected');
    });
  });

  it('never carries the host, user, path or key of the source', () => {
    const summary = deriveLogSourceSummary(
      facts({
        status: status({ host_key_fingerprint: 'SHA256:abc' }),
        source: { enabled: true },
      }),
    );
    expect(Object.keys(summary ?? {}).sort()).toEqual(['error', 'last_line_at', 'state']);
  });
});
