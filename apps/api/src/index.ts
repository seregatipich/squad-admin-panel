import { createGracefulShutdownController } from '@squad/shared-config';
import { loadConfig } from './config.js';
import { buildServer } from './server.js';

async function main() {
  const config = loadConfig();
  const app = await buildServer(config);

  const shutdown = createGracefulShutdownController({
    cleanup: async (signal) => {
      app.log.info({ signal }, 'shutdown requested');
      await app.close();
    },
    onError: (err) => app.log.error({ err: err.message }, 'shutdown failed'),
  });

  await app.listen({ host: config.API_HOST, port: config.API_PORT });
  await shutdown.markReady();
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
