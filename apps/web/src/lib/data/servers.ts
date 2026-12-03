/**
 * Server names for the players/chat/events filters (`GET /servers`).
 * RECONCILE: replace with the servers module of the servers workstream when it lands.
 */
import { collectPages } from '@squad/api-client';
import type { Page, ServerRef } from './dto';
import { getJson } from './transport';

export async function listServerRefs(): Promise<ServerRef[]> {
  const rows = await collectPages<ServerRef>({
    fetchPage: (cursor) => getJson<Page<ServerRef>>('/servers', { cursor, limit: 200 }),
  });
  return rows.map(({ id, name }) => ({ id, name }));
}
