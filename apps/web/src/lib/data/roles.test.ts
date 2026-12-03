// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assignRole,
  bulkDeleteRoleMembers,
  createRole,
  deleteRole,
  exportRoleMembers,
  importRoleMembers,
  listPermissionCatalog,
  listPlayerRoles,
  listRoleMembers,
  listRoles,
  listStaff,
  permissionName,
  unassignRole,
  updateRole,
} from './roles';

afterEach(() => vi.unstubAllGlobals());

function record() {
  const calls: Array<{ call: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        call: `${init?.method ?? 'GET'} ${String(input)}`,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(
        init?.method === 'DELETE'
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify({ items: [], next_cursor: null })),
      );
    }),
  );
  return calls;
}

describe('roles requests', () => {
  it('reads through the real routes with real query keys', async () => {
    const calls = record();
    await listPermissionCatalog();
    await listRoles();
    await listRoleMembers(5, { cursor: 'c', limit: 50 });
    await exportRoleMembers(5);
    await listStaff({ serverId: 's1', limit: 10 });
    await listPlayerRoles(9);
    expect(calls.map((c) => c.call)).toEqual([
      'GET /api/v1/permissions',
      'GET /api/v1/roles?limit=200',
      'GET /api/v1/roles/5/members?cursor=c&limit=50',
      'GET /api/v1/roles/5/members/export',
      'GET /api/v1/staff?server_id=s1&limit=10',
      'GET /api/v1/players/9/roles?limit=200',
    ]);
  });

  it('mutates through the real routes', async () => {
    const calls = record();
    await createRole({ name: 'R', kind: 'staff', rank: 25 });
    await updateRole(7, { name: 'R2', permissions: ['bans:read'] });
    await deleteRole(7);
    await importRoleMembers(7, [{ steam_id: '7656119800000000' }]);
    await bulkDeleteRoleMembers(7, [1, 2]);
    await assignRole(9, { role_id: 7 });
    await unassignRole(9, 3);
    expect(calls.map((c) => c.call)).toEqual([
      'POST /api/v1/roles',
      'PUT /api/v1/roles/7',
      'DELETE /api/v1/roles/7',
      'POST /api/v1/roles/7/members/import',
      'POST /api/v1/roles/7/members/bulk-delete',
      'POST /api/v1/players/9/roles',
      'DELETE /api/v1/players/9/roles/3',
    ]);
    expect(calls[3]?.body).toEqual({ members: [{ steam_id: '7656119800000000' }] });
    expect(calls[4]?.body).toEqual({ assignment_ids: [1, 2] });
  });

  it('names permission codes and falls back to the code', () => {
    expect(permissionName('bans:read')).toMatch(/бан/i);
    expect(permissionName('future:code')).toBe('future:code');
  });
});
