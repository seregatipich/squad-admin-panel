import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { containerOnlyPreHandler } from '../lib/server-runtime.js';

import serverConfigDriftRoutes from './server-configs/drift.js';
import serverConfigFilesRoutes from './server-configs/files.js';
import serverConfigHistoryRoutes from './server-configs/history.js';

export {
  type ReloadOutcome,
  writeVersion,
} from '../lib/server-configs/write.js';

/** Methods that only read; every other method of these routes writes a config file. */
const READ_METHODS = new Set(['GET', 'HEAD']);

/**
 * Server config file routes (`/api/v1/servers/:id/configs...`), one sub-plugin per
 * concern. The sub-plugins inherit the container-only guard registered here.
 * `writeVersion`, `reloadServerConfig`, `ConfigServerNotFoundError`, `ReloadOutcome`
 * and `DRIFT_SWEEP_FILES` stay importable from this module.
 *
 * External servers (`runtime='external'`) are read-only here (issue #212): the
 * read routes answer from the config snapshots the game host pushes (file list
 * and content through `lib/server-configs/snapshot.ts`, history, versions and
 * blame from `config_versions` as for any server, drift with an empty list),
 * and every writing route keeps answering 409 `external_server`.
 */
const serverConfigRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  // Every `:id` in this plugin is a server id; an external server has no
  // container/config tree here, so a write is refused up front with 409
  // external_server. Reads pass and serve the pushed snapshots instead.
  const containerOnly = containerOnlyPreHandler(app);
  fast.addHook('preHandler', async (req, reply) => {
    if (READ_METHODS.has(req.method)) return;
    await containerOnly(req, reply);
  });

  await app.register(serverConfigFilesRoutes);
  await app.register(serverConfigHistoryRoutes);
  await app.register(serverConfigDriftRoutes);
};

export default serverConfigRoutes;
