# `bridge-client` — TypeScript client for the host bridge

Importable as `@squad/bridge-client`. Opens the unix socket (`BRIDGE_SOCKET`, default `/run/panel-host-bridge/bridge.sock`), frames requests as 4-byte BE length + UTF-8 JSON, multiplexes calls by UUIDv7 `id`, and exposes one typed wrapper per bridge method plus streaming calls. Code: [`packages/bridge-client/src/client.ts`](../../../packages/bridge-client/src/client.ts). Options, retry, circuit breaker, timeouts, events and errors: [api.md](api.md). The RPC protocol and method semantics: [bridge api.md](../bridge/api.md).

## Usage

Singleton (Fastify decorator `app.bridge`):

```ts
const info = await app.bridge.call('host_info', {});
```

Per-WebSocket (closing it tears down the bridge subprocess on the host):

```ts
app.get('/api/v1/servers/:id/logs', { websocket: true }, async (sock, req) => {
  await using client = app.makeBridgeClient();
  const stream = client.stream('container_logs_follow', { name: `squad-${req.params.id}` });
  for await (const chunk of stream) sock.send(chunk.data);
});
```

| Use | Accessor |
|---|---|
| Background polling, status reconciler | `app.bridge` (one long-lived instance) |
| WebSocket log streaming, install flow (`depot_update` runs up to 1 h) | `app.makeBridgeClient()` (one connection per use) |

Long streams (`container_logs_follow`, `depot_update`) MUST use a dedicated client: on the shared instance they starve sibling unary calls. Registration: [`apps/api/src/plugins/bridge.ts`](../../../apps/api/src/plugins/bridge.ts).

## Connection lifecycle

- No token is sent; the bridge authenticates the process by `SO_PEERCRED`, so the process needs the `panel` primary GID (socket is `0660 root:panel`).
- `call` throws `BridgeError('transport', 'client is closed')` once `close()` was called; otherwise it connects lazily, registers a pending call (resolve/reject/`onStream`/timer), writes the frame, and settles on the final response. Stream frames go to `onStream` without settling.
- **Decode error** (out-of-sync stream, malformed frame): `attachHandlers` clears the buffer, rejects in-flight calls, destroys the socket and clears `this.socket`, and deliberately does **not** set `closed = true`; the next call reconnects. Setting it would wedge every later caller with `client is closed`.
- **Socket `close`**: pending calls reject with `BridgeError('transport', 'socket closed')`, socket cleared, same reconnect path. Socket `error` is only logged.
- `close()` is intentional teardown: sets `closed = true`, ends the socket, rejects pending calls.

## Testing

`pnpm --filter @squad/bridge-client test` (no external services): `frame.test.ts` (codec, partial frames, oversized), `lifecycle.test.ts` (fake bridge on a temporary Unix socket: reassembly, decode-error recovery, streaming, independent client teardown), `resilience.test.ts` (cancel frames, circuit breaker), `method-policy.test.ts`, plus edge-case and regression tests. Callers' tests replace `app.bridge` with an object implementing the same method signatures (e.g. `apps/api/test/server-logs.test.ts`). Live-socket coverage is `apps/api/test/e2e/bridge-rpc.e2e.test.ts` (`pnpm --filter @squad/api test:e2e`; needs the stack, a running bridge and `PANEL_TEST_URL`/`PANEL_TEST_COOKIE`). See [testing.md](../../development/testing.md).

## Troubleshooting

- **Every call fails with `client is closed`:** something called `close()` on a shared client, or the decode-error path regressed to setting `closed = true` (see above).
- **`connect EACCES /run/panel-host-bridge/bridge.sock`:** the process is not in the `panel` group (`id`, `ls -la` the socket; `sudo usermod -aG panel $USER` and re-login, or `sg panel -c '...'`; in containers use the primary-GID form, see [bridge README](../bridge/README.md#group-membership)). **`ENOENT`:** the bridge is not running (`sudo systemctl status panel-host-bridge`).
- **`forbidden` on file or `containerRun` calls:** the path or image is outside the bridge [allowlists](../bridge/api.md#path-allowlists); build paths from the configs root + `/{uuid}/ServerConfig/` + an allowed file name and never pass user-controlled strings.
- **`timeout` on `container_stop` (120 s):** Squad is ignoring SIGTERM; use a short `timeout_sec` for a faster SIGKILL or `containerRm`. Check `docker logs squad-<uuid> --tail 50`.
- **`bridge frame decode error; dropping socket` in logs:** handled (socket dropped, calls rejected, next call reconnects); if repeated check `sudo journalctl -u panel-host-bridge --since 5min`.
