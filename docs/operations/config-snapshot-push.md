# Config snapshots of external servers

An external server (`runtime='external'`, hosted on another machine) has no config tree on the panel host, and the panel never connects to that machine. Instead the game host **pushes** masked copies of its config files to the panel every two minutes; the panel stores them as `config_versions` rows and shows them on the server's «Конфиги» tab **read-only**: file list, content, history, diff and blame, but no edit, restore, reset, restart or drift action (issue #212). To change a file, change it on the host; the next push shows the change in the history.

## How it works

- The host side is `infrastructure/operations/squad-config-push/squad-config-push.sh`, run by the systemd template units `squad-config-push@<instance>.service` and `.timer` (`OnBootSec=1min`, `OnUnitActiveSec=2min`, `RandomizedDelaySec=15s`). One instance per server; the instance name is the server's slug.
- Each run reads the allowlisted files from `CONFIG_DIR` (the editor allowlist without `License.cfg`: exact names only, so `Server.cfg.bak` and other backups are never read, and symlinks are skipped), masks the value of every `Password=` line of `Rcon.cfg` and every credential in a `RemoteAdminListHosts.cfg` / `RemoteBanListHosts.cfg` URL (`token=`, `key=`, `apikey=`, `api_key=`, `access_token=`, `secret=`, `password=` query values and `user:password@`) as `********`, and sends `{ "files": [{ "name", "content" }] }` with `PUT` to `PANEL_URL/api/v1/public/config-snapshots` (`curl --fail --max-time 30 --proto =https`). The token goes in an `Authorization: Bearer` header that curl reads from stdin, so it is not in the process list. Every run prints one line to the journal and exits non-zero when the push did not land.
- The panel checks the token (one per server, stored as a sha-256 hash in `config_snapshot_tokens`), masks the same secrets again, ignores names outside the allowlist and `License.cfg` (reported back in `ignored`), and appends a `config_versions` row (author «игровой хост», message «снимок с игрового хоста») only for a file whose masked content differs from the newest stored version. An identical push stores nothing but the push time. `config_snapshot_state` records when the latest push arrived and which files it carried; a file the host stops sending shows as missing, its history stays.
- A push that stored at least one version is audited as `server.config.snapshot` (actor `system`/`config-snapshot`, with the token id and file names); unchanged pushes are not audited. Creating and revoking a token are audited without the raw token.
- The page warns when the latest push is older than 30 minutes (timer stopped, host down, token revoked).

API contract: [api.md](../components/api/api.md#config-snapshots-of-external-servers-routesconfig-snapshotsts).

## Requirements on the game host

`bash`, `curl`, `jq` 1.6 or later, systemd, and outbound HTTPS to the panel's public URL. The script only reads: it needs read access to the server's `ServerConfig` directory (it runs as root with `CAP_DAC_READ_SEARCH` only, `ProtectSystem=strict`, `ProtectHome=read-only`).

## Install (one server)

All commands run as root on the **game host**; nothing is installed on the panel host.

1. **Create the token in the panel.** Server → «Настройки» → «Копия конфигов с игрового хоста» → «Создать токен» (needs `config:edit`). The panel shows the raw token and a ready block of commands **once**; copy them before closing the banner. Only the hash is stored, a lost token cannot be shown again: revoke it and create a new one.
2. **Copy the script and the units** from a checkout of this repository (or copy the three files over):

   ```bash
   install -m 0755 infrastructure/operations/squad-config-push/squad-config-push.sh /usr/local/bin/squad-config-push
   install -m 0644 infrastructure/operations/squad-config-push/squad-config-push@.service infrastructure/operations/squad-config-push/squad-config-push@.timer /etc/systemd/system/
   systemctl daemon-reload
   ```

3. **Create the token file and the env file** (the block the panel showed does exactly this; `<instance>` is the server slug, `CONFIG_DIR` must be edited to the real path, see `infrastructure/operations/squad-config-push/squad-config-push.env.example`):

   ```bash
   install -d -m 0700 /etc/squad-config-push
   umask 077 && printf '%s\n' '<token>' > /etc/squad-config-push/<instance>.token
   cat > /etc/squad-config-push/<instance>.env <<'EOF'
   PANEL_URL=https://<panel public URL>
   CONFIG_DIR=/home/squad/<server>/SquadGame/ServerConfig
   TOKEN_FILE=/etc/squad-config-push/<instance>.token
   EOF
   chmod 0600 /etc/squad-config-push/<instance>.env
   ```

   Check `ls -l /etc/squad-config-push`: both files `root root`, mode `-rw-------`.

4. **Run once by hand, then enable the timer:**

   ```bash
   systemctl start squad-config-push@<instance>.service
   journalctl -u squad-config-push@<instance>.service -n 5 --no-pager
   systemctl enable --now squad-config-push@<instance>.timer
   systemctl list-timers 'squad-config-push@*'
   ```

## Verify

- The journal line of a good run reads `squad-config-push: pushed N files to https://…/api/v1/public/config-snapshots: stored S (…), unchanged U, ignored 0`. The first run stores every file; later runs say `stored 0` until a file changes.
- In the panel, the server's «Конфиги» tab shows the files with «Только чтение: копия конфигов с игрового хоста, обновлена … назад», and the token row in settings shows «Последняя отправка».
- Spot-check that `Rcon.cfg` shows `Password=********` and remote-list URLs show `token=********`.

Failure lines name the cause: `PANEL_URL must start with https://`, `CONFIG_DIR … is not a directory`, `TOKEN_FILE … is not readable`, `no config files found in …`, or `push of N files to … failed (curl exit 22, HTTP 401)` (token unknown, revoked, or the server was deleted or is no longer external; the panel answers every one of these with the same 401), `HTTP 413` (body over 2 MiB), `HTTP 429` (more than 60 pushes per minute from one IP).

## Rollback

On the game host, stop and remove the timer; in the panel, revoke the token (server settings → «Отозвать»). Stored copies and their history stay in the panel; nothing on the host was ever changed by this feature.

```bash
systemctl disable --now squad-config-push@<instance>.timer
rm -f /etc/squad-config-push/<instance>.env /etc/squad-config-push/<instance>.token
# when no instance is left:
rm -f /etc/systemd/system/squad-config-push@.service /etc/systemd/system/squad-config-push@.timer /usr/local/bin/squad-config-push
systemctl daemon-reload
```
