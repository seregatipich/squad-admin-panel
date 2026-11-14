# worker-metrics-sampler - Testing

```bash
pnpm --filter @squad/workers exec vitest run --project 'metrics-sampler*'
```

- `sampler.test.ts` runs `createSampler` passes against a mock bridge and Redis (continues after a bridge error, every `xadd` carries `MAXLEN ~ HOST_METRICS_MAXLEN`, memory check on pass 1 and every 4th). `index.test.ts` loads the entry with the runner mocked and asserts the plan.
- `contract.test.ts` spawns `dist/metrics-sampler/index.js` against Redis DB 14, so build first.
- Bridge reconnection is covered only by `apps/api/test/e2e/bridge-rpc.e2e.test.ts`.

See [testing.md](../../../development/testing.md).
