# worker-metrics-sampler - Testing

```bash
pnpm --filter @squad/worker-metrics-sampler test
```

- `sampler.test.ts` and `maxlen.test.ts` use fake timers with a mock bridge and Redis (continues after a bridge error, every `xadd` carries `MAXLEN ~ HOST_METRICS_MAXLEN`).
- `contract.test.ts` spawns `dist/index.js` against Redis DB 14, so build first.
- Bridge reconnection is covered only by `apps/api/test/e2e/bridge-rpc.e2e.test.ts`.

See [testing.md](../../../development/testing.md).
