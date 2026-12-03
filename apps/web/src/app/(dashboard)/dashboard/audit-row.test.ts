import { describe, expect, it } from 'vitest';

import { toAuditRow, toAuditRows } from './audit-row';

const VIEW = {
  id: 42,
  at: '2026-12-03T07:44:42Z',
  actor: 'player:7',
  actor_kind: 'player',
  actor_player_id: 7,
  actor_service_account_id: null,
  action: 'roles.assign',
  outcome: 'denied',
  server_id: '0b6c0d8e-0000-4000-8000-000000000001',
  target_type: 'role_assignment',
  target_id: '9',
  request_id: null,
  ip: null,
  details: { method: 'POST' },
};

describe('toAuditRow', () => {
  it('reads a garnison-backend row into the journal shape', () => {
    expect(toAuditRow(VIEW)).toMatchObject({
      id: '42',
      created_at: '2026-12-03T07:44:42Z',
      actor_kind: 'steam',
      actor_player_id: '7',
      action_type: 'roles.assign',
      target_type: 'role_assignment',
      target_id: '9',
      status_code: 403,
      context: { method: 'POST', server_id: VIEW.server_id },
    });
  });

  it('prefers the HTTP status in details over the outcome', () => {
    expect(toAuditRow({ ...VIEW, outcome: 'error', details: { status: 502 } })?.status_code).toBe(
      502,
    );
  });

  it('names the system and service actors', () => {
    expect(
      toAuditRow({ ...VIEW, actor: 'system', actor_kind: 'system', actor_player_id: null }),
    ).toMatchObject({ actor_kind: 'system', actor_system_label: null, actor_player_id: null });
    expect(
      toAuditRow({
        ...VIEW,
        actor: 'service:backup-bot',
        actor_kind: 'service',
        actor_player_id: null,
        actor_service_account_id: 'svc-1',
      }),
    ).toMatchObject({
      actor_kind: 'service',
      actor_system_label: 'backup-bot',
      actor_token_id: 'svc-1',
    });
  });

  it('drops rows it cannot read instead of throwing in the renderer', () => {
    expect(toAuditRows({ items: [VIEW, null, { id: 1 }], next_cursor: null })).toHaveLength(1);
    expect(toAuditRows(null)).toEqual([]);
  });
});
