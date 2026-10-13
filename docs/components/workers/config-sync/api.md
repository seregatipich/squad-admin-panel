# worker-config-sync — API surface

No inbound HTTP/RPC. The worker consumes `events:admins-cfg-sync:<server_id>`; for outbox messages it confirms the file and the exact worker-rcon result (never the old `rcon:status`).

## Input: `events:admins-cfg-sync:<server_id>`

Per-server stream, consumer group `config-sync`. One field `event` (JSON of `AdminsCfgSyncEvent`). The API and mutation workers write one PostgreSQL outbox row per server; only the post-commit relay does `XADD ... MAXLEN ~ 10000` (`ADMINS_CFG_SYNC_STREAM_MAX_LEN` in `@squad/db`) and adds `_outbox_id`. An event trimmed during a long outage is recovered by the next drift sweep.

```ts
interface AdminsCfgSyncEvent {
  reason: string;                // 'role.create' | 'role.update' | 'role.delete'
                                 // | 'player.role.assign' | 'player.role.unassign'
                                 // | 'role.member.add' | 'role.member.remove'
                                 // | 'force_sync' | 'drift_check' | 'unknown'
  actor_player_id: string|null;  // null for system
  enqueued_at: string;           // ISO
  request_id?: string;
  forceWrite?: boolean;          // alternative to reason='force_sync'
  _outbox_id?: string;           // stable UUID added by the relay
}
```

Success first sets `applied_at` in PostgreSQL, then one Lua script does `XACK` + exact `XDEL`. An error stays unacked for reclaim; a corrupted or already-applied old message is also deleted so the ACKed tail does not grow.

Reclaim: `XAUTOCLAIM` every `ADMINS_CFG_RECLAIM_INTERVAL_MS` (30 s) and once at boot, per active server, `MIN-IDLE-TIME = ADMINS_CFG_RECLAIM_MIN_IDLE_MS` (60 s), `COUNT 50`. It takes over entries left by a crashed or renamed (`consumer-${pid}-${rand}`) consumer and entries intentionally left pending while the bridge is `unreachable`. Reclaimed entries follow the normal path.

## Output: `rcon:commands:<server_id>`

For an outbox of a live server the command is sent even if the file hash already matches (a byte match does not prove Squad re-read the file):

```
XADD rcon:commands:<server_id> MAXLEN ~ 500 * request <json>
```

`<json>` is a `rconCommandRequestSchema` document with `request_id = admins-cfg-sync:<outbox_id>`, `command = AdminReloadServerConfig`. The worker waits up to 4 s and accepts only an `rconCommandResultSchema` with exact `server_id`, `request_id`, `command` and `ok=true`. `rejected|timeout|invalid_result|unavailable` are stored as a safe code in the outbox, leave `applied_at=NULL` and block `XACK`/`XDEL`.

## Output: `admins-cfg:status:<server_id>`

JSON, TTL 24 h, refreshed every cycle. Read by `GET /api/v1/admins-cfg/drift?server_id=<uuid>` and `<AdminsCfgDriftBanner>`.

```ts
interface AdminsCfgStatus {
  state: 'unknown' | 'in_sync' | 'drift' | 'unreachable' | 'syncing';
  last_synced_at: string | null;
  last_segment_hash: string | null;  // sha256 of the segment last seen in the file
  last_db_hash: string | null;       // sha256 of the DB-derived segment
  groups_count?: number;
  admins_count?: number;
  error?: string | null;
  unreachable_since?: string | null; // start of the current outage
}
```

## Output: `audit_log` rows

Appended with `appendWorkerAuditInSavepoint` (`src/audit.ts`) as the last statement of the per-server lease transaction ([flows.md](./flows.md)); the hash chain (`row_hash = sha256(prev_hash || canonical_json(payload))`) is shared with API-appended rows.

```jsonc
{
  "actor_kind": "system",            // "steam" if a user triggered the sync
  "actor_system_label": "worker-config-sync",
  "action_type": "admins_cfg.synced", // or "admins_cfg.force_synced"
  "target_type": "server",
  "target_id": "<server_uuid>",
  "before_snapshot": { "segment_hash": "<sha256-hex|null>" },
  "after_snapshot":  { "segment_hash": "<sha256-hex>" },
  "context": { "reason": "...", "groups_count": 5, "admins_count": 247, "reload": "enqueued" }
}
```

A failed attempt appends `admins_cfg.sync_failed` with `after_snapshot: null` and `context: { reason, phase: "file_read" | "file_atomic_write", error, groups_count, admins_count }`.

## Bridge methods

Only `bridge.fileRead({ path })` (`not_found` = empty file, the first sync after install) and `bridge.fileAtomicWrite({ path, content })` (`.tmp`, fsync, rename, fsync dir). Path: `/var/lib/squad-panel/configs/{server_id}/ServerConfig/Admins.cfg`, already allowed by the bridge.
