# worker-audit-archiver - API surface

No HTTP surface and no diagnostic events. The only output is the heartbeat key `worker:heartbeat:audit-archiver` (every 5 s, TTL 30 s) with status `"архивация не реализована (P1)"`.

Planned: archive-run metadata (last run timestamp, row count) in Redis for the audit UI.
