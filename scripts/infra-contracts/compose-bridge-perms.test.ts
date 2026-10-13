import { describe, expect, it } from 'vitest';
import { composeServices, DEPLOYMENTS, listOf } from './compose-model';

// Match the runtime directory; both legacy single-file mounts
// (`/run/panel-host-bridge.sock`) and the current directory mount
// (`/run/panel-host-bridge`) start with this prefix.
const BRIDGE_PATH_PREFIX = '/run/panel-host-bridge';
const DIRECTORY_MOUNT = '/run/panel-host-bridge:/run/panel-host-bridge';

describe.each(DEPLOYMENTS)('%s — bridge socket permissions contract', (file) => {
  const bridgeUsers = [...composeServices(file)].filter(([, service]) =>
    listOf(service, 'volumes').some((volume) => volume.startsWith(BRIDGE_PATH_PREFIX)),
  );

  it('finds at least one service that mounts the bridge runtime directory', () => {
    expect(bridgeUsers.length).toBeGreaterThan(0);
  });

  for (const [name, service] of bridgeUsers) {
    it(`${name}: declares panel GID via user: (not group_add:)`, () => {
      // Any uid works for SO_PEERCRED; the primary GID is what the bridge checks.
      // Only the api keeps uid 0 (#47, see compose-hardening.test.ts).
      expect(
        service.user,
        [
          `Service "${name}" mounts ${BRIDGE_PATH_PREFIX} but does not set primary GID via user: directive.`,
          `The bridge SO_PEERCRED check inspects only the primary GID; group_add adds`,
          `to the supplementary list which is NOT checked. Fix:`,
          `  user: "<uid>:\${PANEL_GID:-987}"`,
          `See docs/components/bridge/troubleshooting.md.`,
        ].join('\n'),
      ).toMatch(/^\d+:\$\{PANEL_GID:-987\}$/);
      expect(
        service.group_add,
        `Service "${name}" mounts the bridge socket and uses group_add: — this fails SO_PEERCRED. Use user: "<uid>:\${PANEL_GID:-987}" instead.`,
      ).toBeUndefined();
    });

    it(`${name}: bind-mounts the bridge runtime DIRECTORY, not the socket file`, () => {
      const volumes = listOf(service, 'volumes');
      expect(
        volumes,
        [
          `Service "${name}" must mount the directory, not the socket file:`,
          `  - ${DIRECTORY_MOUNT}`,
          `Bind-mounting the socket file directly freezes the container on the`,
          `original inode; every bridge restart rotates the inode and consumers`,
          `disconnect permanently until recreated.`,
        ].join('\n'),
      ).toContain(DIRECTORY_MOUNT);
      expect(
        volumes.filter((volume) => volume.startsWith(`${BRIDGE_PATH_PREFIX}.sock`)),
        `Service "${name}" still uses the legacy single-file mount /run/panel-host-bridge.sock — replace it with the directory mount above.`,
      ).toEqual([]);
    });
  }
});
