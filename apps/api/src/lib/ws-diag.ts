import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';

/**
 * Emits the `ws.connected` diagnostic event for a freshly opened WebSocket and
 * arranges `ws.disconnected` and `ws.error` for the rest of its life.
 *
 * Listeners are added next to the route's own `close`/`error` handlers, so a
 * route keeps its cleanup separate. Emitting never throws: a failed diag write
 * must not take the socket down.
 *
 * @param app - The app whose `diag` receives the events.
 * @param socket - The accepted socket.
 * @param req - The upgrade request; its URL is part of every event.
 * @param serverId - The server the socket is scoped to, for per-server streams.
 */
export function trackWsLifecycle(
  app: FastifyInstance,
  socket: WebSocket,
  req: FastifyRequest,
  serverId?: string,
): void {
  const scope = serverId === undefined ? { url: req.url } : { url: req.url, serverId };
  const emit = (
    kind: string,
    severity: 'info' | 'warn',
    message: string,
    payload: Record<string, unknown>,
  ): void => {
    app.diag
      .emit({ component: 'api', kind, severity, message, payload, ...(serverId && { serverId }) })
      .catch(() => undefined);
  };

  emit('ws.connected', 'info', `ws ${req.url} connected`, scope);
  socket.on('close', (code, reason) => {
    const closedWith = { code, reason: reason.toString().slice(0, 200), ...scope };
    emit('ws.disconnected', 'info', `ws ${req.url} closed code=${code}`, closedWith);
  });
  socket.on('error', (err) => {
    const failedWith = { errorMessage: err.message, url: req.url };
    emit('ws.error', 'warn', `ws error: ${err.message}`, failedWith);
  });
}
