/**
 * Config snapshots of external servers (issue #212): the game host pushes
 * copies of its config files to the panel, which stores them in
 * `config_versions` and shows them read-only. The panel never connects to the
 * host. See `routes/config-snapshots.ts` and
 * `docs/operations/config-snapshot-push.md`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { ALLOWED_CONFIG_FILES, type AllowedConfigFile } from '@squad/shared-config';
import { CONFIG_SECRET_MASK, maskConfigSecrets } from './config-secrets.js';

/** Prefix of a raw push token; it never collides with a panel API token (`sqp_`). */
export const CONFIG_SNAPSHOT_TOKEN_PREFIX = 'sqcs_';

/** 32 bytes is 43 base64url characters, far beyond any feasible enumeration. */
const CONFIG_SNAPSHOT_TOKEN_BYTES = 32;

/** `config_versions.author_label` of every snapshot version. */
export const SNAPSHOT_AUTHOR_LABEL = 'игровой хост';

/** `config_versions.message` of every snapshot version. */
export const SNAPSHOT_MESSAGE = 'снимок с игрового хоста';

/** Ingest path, relative to `PANEL_PUBLIC_URL`. */
export const CONFIG_SNAPSHOT_INGEST_PATH = '/api/v1/public/config-snapshots';

/**
 * Files a snapshot may carry: the editor allowlist without `License.cfg`,
 * whose key the panel never stores (it is panel-managed for container servers
 * and none of the panel's business for external ones).
 */
export const SNAPSHOT_FILES: readonly AllowedConfigFile[] = ALLOWED_CONFIG_FILES.filter(
  (name) => name !== 'License.cfg',
);

/** Whether `name` is a file a snapshot may store. */
export function isSnapshotFile(name: string): name is AllowedConfigFile {
  return (SNAPSHOT_FILES as readonly string[]).includes(name);
}

/** A freshly minted token: `raw` is shown once, only `hash` is stored. */
export interface MintedConfigSnapshotToken {
  raw: string;
  /** Hex sha-256 of `raw`, the only form written to `config_snapshot_tokens`. */
  hash: string;
}

export function mintConfigSnapshotToken(): MintedConfigSnapshotToken {
  const raw = `${CONFIG_SNAPSHOT_TOKEN_PREFIX}${randomBytes(CONFIG_SNAPSHOT_TOKEN_BYTES).toString('base64url')}`;
  return { raw, hash: hashConfigSnapshotToken(raw) };
}

export function hashConfigSnapshotToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** Files whose lines are URLs that may carry a credential in the query string. */
const URL_LIST_FILES: ReadonlySet<string> = new Set([
  'RemoteAdminListHosts.cfg',
  'RemoteBanListHosts.cfg',
]);

/**
 * Query parameters treated as credentials in a remote-list URL. The panel's own
 * remote lists use `token=` (`lib/remote-lists.ts`); the others are the names
 * third-party list hosts commonly use.
 */
const SECRET_QUERY_PARAM_RE =
  /([?&](?:token|key|apikey|api_key|access_token|secret|password)=)([^&#\s]+)/gi;

/** `user:password@` credentials embedded in a URL authority. */
const URL_USERINFO_RE = /(\b[a-z][a-z0-9+.-]*:\/\/[^/@\s:]*:)([^/@\s]+)(@)/gi;

/**
 * Masks every secret a snapshot file may carry before it reaches the
 * append-only `config_versions` table: the `Rcon.cfg` password (through
 * {@link maskConfigSecrets}), and in `RemoteAdminListHosts.cfg` /
 * `RemoteBanListHosts.cfg` the value of credential query parameters and of a
 * URL password. The mask is {@link CONFIG_SECRET_MASK}, so masking is
 * idempotent and a host that already masked (the push script does) produces
 * the same bytes.
 *
 * @param name - Config file name.
 * @param content - File content as pushed by the host.
 * @returns The content safe to store and show.
 */
export function maskSnapshotSecrets(name: string, content: string): string {
  const masked = maskConfigSecrets(name, content);
  if (!URL_LIST_FILES.has(name)) return masked;
  return masked
    .replace(SECRET_QUERY_PARAM_RE, (_match, prefix: string) => `${prefix}${CONFIG_SECRET_MASK}`)
    .replace(
      URL_USERINFO_RE,
      (_match, prefix: string, _password: string, at: string) =>
        `${prefix}${CONFIG_SECRET_MASK}${at}`,
    );
}

/**
 * Shell commands an operator runs as root on the game host to install the
 * push timer for one server, shown once next to the raw token. The
 * `CONFIG_DIR` line is a placeholder the operator edits: the panel does not
 * know where the server lives on its host.
 *
 * @param panelPublicUrl - `PANEL_PUBLIC_URL`, with or without a trailing slash.
 * @param instance - Instance name of the systemd template units (the server slug).
 * @param rawToken - The raw token.
 */
export function configSnapshotInstallSnippet(
  panelPublicUrl: string,
  instance: string,
  rawToken: string,
): string {
  const panelUrl = panelPublicUrl.replace(/\/+$/, '');
  const dir = '/etc/squad-config-push';
  return [
    `install -d -m 0700 ${dir}`,
    `umask 077 && printf '%s\\n' '${rawToken}' > ${dir}/${instance}.token`,
    `cat > ${dir}/${instance}.env <<'EOF'`,
    `PANEL_URL=${panelUrl}`,
    'CONFIG_DIR=/home/squad/<server>/SquadGame/ServerConfig',
    `TOKEN_FILE=${dir}/${instance}.token`,
    'EOF',
    `chmod 0600 ${dir}/${instance}.env`,
    `systemctl enable --now squad-config-push@${instance}.timer`,
    `systemctl start squad-config-push@${instance}.service && journalctl -u squad-config-push@${instance}.service -n 5 --no-pager`,
  ].join('\n');
}

/** Pushes allowed from one IP per minute; a host pushes each server once every 2 minutes. */
export const CONFIG_SNAPSHOT_PUSHES_PER_MINUTE = 60;
export const CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX = 'config-snapshots:push-rl:';

/**
 * Request body cap of the ingest, in bytes. Every allowlisted file of a real
 * server together stays far below it; `Bans.cfg` is the only file that grows
 * with use (one line per ban), and 2 MiB of JSON still holds tens of thousands
 * of ban lines. A larger push is answered 413 and stores nothing.
 */
export const CONFIG_SNAPSHOT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
