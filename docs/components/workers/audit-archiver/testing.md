# worker-audit-archiver - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project 'audit-archiver*'
```

Tests live in `apps/workers/test/audit-archiver/`: `archive.test.ts` (heartbeat TTL <= 30 s, no throw without Redis) and `contract.test.ts` (spawns `dist/audit-archiver/index.js` on Redis DB 14: heartbeat within 30 s, exit 0 on SIGTERM within 5 s). See [testing.md](../../../development/testing.md) for the shared setup.

Archival logic is not implemented, so it is untested. When it ships it needs hash-chain verification, JSONL round-trip, deletion via the view, no deletion of rows that fail verification, and retry after a failed run; `scripts/verify-audit-chain.ts` is the integration baseline.
