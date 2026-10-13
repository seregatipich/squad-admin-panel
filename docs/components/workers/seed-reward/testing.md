# Testing

Provision an isolated migrated database, build the worker, and run its
integration and heartbeat contracts:

```bash
eval "$(bash scripts/new-test-db.sh seed-reward)"
pnpm --filter @squad/workers build
pnpm --filter @squad/workers exec vitest run --project seed-reward
```

The integration test grants at the exact threshold, revokes below it, and
asserts both audit actions and ROLE-2 side effects. It also proves that Owner
and manually assigned roles are never replaced and that a zero threshold grants
nothing.
