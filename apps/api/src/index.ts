import { createGracefulShutdownController, resolveRconHost } from '@squad/shared-config';
import { loadConfig } from './config.js';
import { logRconFirewallPlan, planRconFirewall } from './lib/rcon-firewall.js';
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

  // A wrong source leaves the panel without RCON and nothing else says why (#262).
  logRconFirewallPlan(
    app.log,
    await planRconFirewall(config.PANEL_RCON_SOURCE_CIDR, resolveRconHost(null)),
  );
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
