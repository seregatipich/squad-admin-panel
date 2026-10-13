# Flows

## Expire roles

`runRoleExpiryTick` reads up to 500 expired assignments. In one transaction it clears each with a guarded update (skipping rows that changed since the scan), writes one audit row per player, deletes the player's sessions and inserts the outbox rows. After the commit it deletes `session:<id>` keys and publishes `session.revoked` to `live-bus`; a failure there is `role_expirer.session_notify_failed` and does not undo the expiry.

The scan skips the system Owner role and any role an active subscription is about to renew (tier maps to the current role and `next_renewal_at` is at most one day after `role_expires_at`). The expiry tick runs every minute and renewal hourly, so without this guard a paying subscriber would lose the role and all panel sessions at each period boundary. A `cancelled` or `expired` subscription gives no protection.

Admins.cfg writing stays with `worker-config-sync`; this worker only inserts outbox rows, relayed to `events:admins-cfg-sync:<serverId>` like the role mutation routes.

## Scheduling

`runWorker` runs the expiry, reminder and renewal passes once at startup in that order, then arms one interval per pass. A pass still running when its interval fires is skipped. A failed startup expiry pass aborts the worker with exit 1; a failed startup reminder or renewal pass is logged and the worker carries on.
