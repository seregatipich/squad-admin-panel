import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestUser } from './request-user.js';

/**
 * Gate for the map routes that change the live server: the caller needs the
 * Squad `changemap` permission. Sets the 403 status on denial.
 *
 * @returns The error body to send, or `null` when the caller may proceed.
 */
export function requireChangemap(
  req: FastifyRequest,
  reply: FastifyReply,
): { error: string; required_squad_permission?: string } | null {
  if (!requestUser(req).permissions.squadPermissions.has('changemap')) {
    reply.code(403);
    return { error: 'forbidden', required_squad_permission: 'changemap' };
  }
  return null;
}
