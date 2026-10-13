# Testing

```bash
eval "$(bash scripts/new-test-db.sh seed-reward)"
pnpm --filter @squad/worker-seed-reward build
pnpm --filter @squad/worker-seed-reward test
```

Needs a migrated database and Redis; the build is required by the heartbeat contract test. The integration test covers grant at the exact threshold, revoke below it, both audit actions, that Owner and manual roles are never replaced, and that a zero threshold grants nothing.
