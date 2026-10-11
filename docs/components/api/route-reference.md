# API route reference

Generated from the registered routes by `apps/api/test/route-reference.test.ts`; do not edit
by hand. Regenerate with
`UPDATE_ROUTE_REFERENCE=1 pnpm --filter @squad/api exec vitest run test/route-reference.test.ts`.
Routes registered by plugins (`/health`, `/ready`, `/metrics`, `/api/docs`) are not part of
`registerRoutes()` and are described in [api.md](./api.md), which also has request and response
shapes and the behaviour behind each route;
permission keys are described in [rbac.md](../../architecture/rbac.md).

*Access* is the rule of the global auth hook: `public` needs no session, a permission list needs
every listed key, `signed in` needs any panel session. *Audit* is the `audit_log` row the
audit hook writes after a mutating request.

## admins-cfg

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/admins-cfg/drift` | `admin_group:view` | — |
| POST | `/api/v1/admins-cfg/sync` | `admin_group:edit` | `admins_cfg.force_sync` on `server` |

## alert-rules

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/alert-rules` | `trigger:view` | — |
| POST | `/api/v1/alert-rules` | `role:edit` | `alert_rule.create` on `alert_rule` |
| PUT | `/api/v1/alert-rules/:id` | `role:edit` | `alert_rule.update` on `alert_rule` |
| DELETE | `/api/v1/alert-rules/:id` | `role:edit` | `alert_rule.delete` on `alert_rule` |
| GET | `/api/v1/alerts` | `trigger:view` | — |

## analytics

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/analytics/dashboard` | `server:view` | — |

## appeals

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/appeals` | `mod:unban` | — |
| GET | `/api/v1/appeals/:id` | `mod:unban` | — |
| PATCH | `/api/v1/appeals/:id` | `mod:unban` | `appeal.status_change` on `ban_appeal` |

## audit

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/audit` | `audit:view` | — |
| GET | `/api/v1/audit/verify-chain` | `audit:view` | — |

## auth-discord

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/auth/discord/login` | signed in | — |
| GET | `/api/v1/auth/discord/callback` | signed in | — |
| DELETE | `/api/v1/players/me/discord/link` | signed in | `integration.discord.unlink` on `player_discord_link` |
| DELETE | `/api/v1/players/:playerId/discord/link` | role flag `canAssignRoles` | `integration.discord.unlink` on `player_discord_link` |
| GET | `/api/v1/players/:playerId/discord` | `player:view` | — |

## auth-steam

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/auth/steam/login` | public | — |
| GET | `/api/v1/auth/steam/callback` | public | — |

## auth

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/auth/logout` | self-service session | `user.logout` on `session` |
| GET | `/api/v1/me` | self-service session | — |
| GET | `/api/v1/me/names` | signed in | — |
| GET | `/api/v1/me/sessions` | signed in | — |
| DELETE | `/api/v1/me/sessions/:id` | signed in | `user.session.revoke` on `session` |
| DELETE | `/api/v1/me/sessions` | signed in | `user.session.revoke_all` on `session` |

## automation-rules

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/automation-rules` | `trigger:view` | — |
| POST | `/api/v1/automation-rules` | `trigger:edit` | `automation_rule.create` on `automation_rule` |
| PUT | `/api/v1/automation-rules/:id` | `trigger:edit` | `automation_rule.update` on `automation_rule` |
| DELETE | `/api/v1/automation-rules/:id` | `trigger:edit` | `automation_rule.delete` on `automation_rule` |
| POST | `/api/v1/automation-rules/:id/dry-run` | `trigger:edit` | `automation_rule.dry_run` on `automation_rule` |
| GET | `/api/v1/automation-runs` | `trigger:view` | — |

## balancer

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/balancer/settings` | `balancer:view` | — |
| PUT | `/api/v1/balancer/settings` | `balancer:edit` | `balancer.settings.update` on `balancer_settings` |
| GET | `/api/v1/balancer/proposals` | `balancer:view` | — |
| GET | `/api/v1/balancer/proposals/:id` | `balancer:view` | — |
| POST | `/api/v1/balancer/proposals/:id/decision` | `balancer:edit` | `balancer.proposal.decision` on `balancer_proposal` |

## ban-sources

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/ban-sources` | `ban_source:view` | — |
| GET | `/api/v1/ban-sources/options` | `ban_source:view` | — |
| GET | `/api/v1/ban-sources/:id` | `ban_source:view` | — |
| POST | `/api/v1/ban-sources` | role flag `canManageBanSources` | `ban_source.create` on `ban_source` |
| PUT | `/api/v1/ban-sources/:id` | role flag `canManageBanSources` | `ban_source.update` on `ban_source` |
| DELETE | `/api/v1/ban-sources/:id` | role flag `canManageBanSources` | `ban_source.delete` on `ban_source` |
| POST | `/api/v1/ban-sources/:id/sync` | role flag `canManageBanSources` | `ban_source.sync` on `ban_source` |

## banned-ips

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/banned-ips` | signed in | — |
| POST | `/api/v1/banned-ips` | squad permission `ban` | `banned_ip.create` on `banned_ip` |
| PATCH | `/api/v1/banned-ips/:id` | squad permission `ban` | `banned_ip.update` on `banned_ip` |
| DELETE | `/api/v1/banned-ips/:id` | squad permission `ban` | `banned_ip.delete` on `banned_ip` |

## banned-names

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/banned-names` | `player:view` | — |
| GET | `/api/v1/banned-names/check` | `player:view` | — |
| POST | `/api/v1/banned-names` | squad permission `ban` | `banned_name.create` on `banned_name` |
| PATCH | `/api/v1/banned-names/:id` | squad permission `ban` | `banned_name.update` on `banned_name` |
| DELETE | `/api/v1/banned-names/:id` | squad permission `ban` | `banned_name.delete` on `banned_name` |

## chat

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/chat/messages` | `events:view` | — |
| GET | `/api/v1/chat/messages/count` | `events:view` | — |

## clans

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/clans` | `player:view` | — |
| GET | `/api/v1/clans/:id` | `player:view` | — |
| GET | `/api/v1/clans/:id/online` | `player:view` | — |
| GET | `/api/v1/clans/:id/matches` | `player:view` | — |
| GET | `/api/v1/clans/:id/stats` | `player:view` | — |
| GET | `/api/v1/clans/:id/stats/export` | `player:view` | — |
| POST | `/api/v1/clans` | `player:view` | `clan.create` on `clan` |
| PATCH | `/api/v1/clans/:id` | `player:view` | `clan.update` on `clan` |
| PATCH | `/api/v1/clans/:id/settings` | `player:view` | `clan.settings.update` on `clan` |
| PATCH | `/api/v1/clans/:id/expire` | `player:view` | `clan.expire.update` on `clan` |
| DELETE | `/api/v1/clans/:id` | `player:view` | `clan.disband` on `clan` |
| GET | `/api/v1/clans/:id/members` | `player:view` | — |
| GET | `/api/v1/clans/:id/roster/export` | `player:view` | — |
| POST | `/api/v1/clans/:id/members` | `player:view` | `clan.member.add` on `clan` |
| PATCH | `/api/v1/clans/:id/members/:playerId` | `player:view` | `clan.member.role` on `clan` |
| DELETE | `/api/v1/clans/:id/members/:playerId` | `player:view` | `clan.member.remove` on `clan` |
| POST | `/api/v1/clans/:id/transfer-leadership` | `player:view` | `clan.leadership.transfer` on `clan` |
| PUT | `/api/v1/clans/:id/members/:playerId/priority` | `player:view` | `clan.member.priority` on `clan` |

## combat-events

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/combat-events` | role flag `combatView` | — |
| GET | `/api/v1/combat-events/export` | role flag `combatView` | — |

## depot

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/depot` | `server:view` | — |
| POST | `/api/v1/depot/update` | `server:install` | `depot.update` on `depot` |
| GET | `/api/v1/depot/progress/ws` | `server:view` | — |

## discord-interactions

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/integrations/discord/interactions` | public | `discord.interaction` on `discord_command` |

## economy

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/bonus-balance` | `player:view` | — |
| GET | `/api/v1/players/:playerId/bonus-transactions` | `player:view` | — |
| GET | `/api/v1/players/:playerId/bonus-transactions/count` | `player:view` | — |
| POST | `/api/v1/players/:playerId/bonus-adjustments` | role flag `canManageEconomy` | `player.bonus.adjust` on `player` |
| GET | `/api/v1/bonus-shop/tiers` | `player:view` | — |
| POST | `/api/v1/players/:playerId/bonus-purchases` | role flag `canManageEconomy`, `canAssignRoles` | `player.bonus.purchase` on `player` |

## events

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/events` | `events:view` | — |
| GET | `/api/v1/events/count` | `events:view` | — |
| GET | `/api/v1/events/export` | `events:view` | — |
| GET | `/api/v1/events/:eventId` | `events:view` | — |

## external-bans

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/external-bans` | `ban_source:view` | — |
| POST | `/api/v1/players/:playerId/external-bans/:externalBanId/local-ban` | squad permission `ban` | `external_ban.local_ban` on `player` |
| GET | `/api/v1/external-bans` | `ban_source:view` | — |

## host-actions

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/host/restart` | `host:manage` | `host.bridge.restart` on `host` |
| POST | `/api/v1/host/cleanup-orphans` | `host:manage` | `host.cleanup_orphans` on `host` |
| POST | `/api/v1/host/docker-prune` | `host:manage` | `host.docker_prune` on `host` |

## host-backup

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/host/backups` | `host:manage` | — |
| POST | `/api/v1/host/backups` | `host:manage` | `backup.run` on `backup` |
| POST | `/api/v1/host/backups/:id/restore` | `host:manage` | `backup.restore` on `backup` |

## host

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/host/info` | `host:view` | — |
| GET | `/api/v1/host/metrics` | `host:metrics` | — |
| GET | `/api/v1/host/disk-usage` | `host:view` | — |
| GET | `/api/v1/host/bridge-status` | `host:view` | — |
| GET | `/api/v1/host/metrics/history` | `host:metrics` | — |

## integrations-balancer

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/integrations/balancer/proposals` | public | — |

## integrations-discord-role-mappings

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/integrations/discord/role-mappings` | `integration:manage` | — |
| POST | `/api/v1/integrations/discord/role-mappings` | `integration:manage` | `discord.role_mapping.create` on `discord_role_mapping` |
| PATCH | `/api/v1/integrations/discord/role-mappings/:id` | `integration:manage` | `discord.role_mapping.update` on `discord_role_mapping` |
| DELETE | `/api/v1/integrations/discord/role-mappings/:id` | `integration:manage` | `discord.role_mapping.delete` on `discord_role_mapping` |
| POST | `/api/v1/integrations/discord/role-mappings/reconcile` | `integration:manage` | `discord.role_mapping.reconcile` on `discord_role_mapping` |

## integrations-discord

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/integrations/discord` | `integration:manage` | — |
| PUT | `/api/v1/integrations/discord` | `integration:manage` | `integration.discord.update` on `discord_integration` |
| GET | `/api/v1/integrations/discord/webhooks` | `integration:manage` | — |
| POST | `/api/v1/integrations/discord/webhooks` | `integration:manage` | `integration.discord.webhook.create` on `discord_webhook` |
| PUT | `/api/v1/integrations/discord/webhooks/:id` | `integration:manage` | `integration.discord.webhook.update` on `discord_webhook` |
| DELETE | `/api/v1/integrations/discord/webhooks/:id` | `integration:manage` | `integration.discord.webhook.delete` on `discord_webhook` |
| POST | `/api/v1/integrations/discord/webhooks/:id/test` | `integration:manage` | `integration.discord.webhook.test` on `discord_webhook` |
| GET | `/api/v1/integrations/discord/templates` | `integration:manage` | — |
| GET | `/api/v1/integrations/discord/templates/:eventType` | `integration:manage` | — |
| PUT | `/api/v1/integrations/discord/templates/:eventType` | `integration:manage` | `integration.discord.template.update` on `discord_message_template` |
| POST | `/api/v1/integrations/discord/templates/:eventType/reset` | `integration:manage` | `integration.discord.template.reset` on `discord_message_template` |
| POST | `/api/v1/integrations/discord/templates/:eventType/preview` | `integration:manage` | `integration.discord.template.preview` on `discord_message_template` |
| GET | `/api/v1/integrations/discord/status-channels` | `integration:manage` | — |
| PUT | `/api/v1/integrations/discord/servers/:serverId/status-channel` | `integration:manage` | `discord.status_channel.set` on `server` |

## integrations-geoip

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/integrations/geoip` | `integration:manage` | — |
| PUT | `/api/v1/integrations/geoip` | `integration:manage` | `integration.geoip.update` on `geoip_settings` |

## issues

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/issues/labels` | `issue:view` | — |
| POST | `/api/v1/issues` | `issue:view` | `issue.create` on `issue` |
| GET | `/api/v1/issues` | `issue:view` | — |
| GET | `/api/v1/issues/:id` | `issue:view` | — |
| PATCH | `/api/v1/issues/:id` | `issue:view` | `issue.update` on `issue` |
| POST | `/api/v1/issues/:id/comments` | `issue:view` | `issue.comment.create` on `issue` |
| POST | `/api/v1/issues/:id/links` | `issue:view` | `issue.link.create` on `issue` |
| DELETE | `/api/v1/issues/:id/links/:linkId` | `issue:view` | `issue.link.delete` on `issue` |
| GET | `/api/v1/players/:playerId/issues` | `issue:view` | — |

## layers

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/layers` | `server:view` | — |

## leaderboards-bonuses

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/leaderboards/bonuses` | `player:view` | — |

## leaderboards

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/leaderboards` | `player:view` | — |

## live

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/ws/live` | `server:view` | — |

## logs

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/logs` | `host:view` | — |
| GET | `/api/v1/logs/export` | `host:view`, `host:metrics`, `audit:view`, `server:download_logs` | `logs.export` on `panel_logs` |

## mark-types

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/mark-types` | `role:edit` | `mark_type.create` on `mark_type` |
| PATCH | `/api/v1/mark-types/:id` | `role:edit` | `mark_type.update` on `mark_type` |
| PATCH | `/api/v1/mark-types/reorder` | `role:edit` | `mark_type.reorder` on `mark_type` |

## marks

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/mark-types` | `player:view` | — |
| GET | `/api/v1/marks/active-summary` | `player:view` | — |
| GET | `/api/v1/players/:playerId/marks` | `player:view` | — |
| POST | `/api/v1/players/:playerId/marks` | `player:set_flags` | `player.mark.set` on `player_mark` |
| DELETE | `/api/v1/players/:playerId/marks/:markId` | `player:set_flags` | `player.mark.clear` on `player_mark` |

## matches

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/matches` | `events:view` | — |
| GET | `/api/v1/matches/count` | `events:view` | — |
| GET | `/api/v1/matches/export` | `events:view` | — |
| GET | `/api/v1/matches/:id` | `events:view` | — |

## me-tokens

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/me/tokens` | signed in | — |
| POST | `/api/v1/me/tokens` | signed in | `user.api_token.create` on `api_token` |
| DELETE | `/api/v1/me/tokens/:id` | signed in | `user.api_token.revoke` on `api_token` |

## media-links

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/media/:id/links` | `player:view` | `media.link.attach` on `media_link` |
| DELETE | `/api/v1/media/:id/links` | signed in | `media.link.detach` on `media_link` |
| GET | `/api/v1/players/:playerId/media` | `player:view` | — |
| GET | `/api/v1/moderation-actions/:id/media` | `player:view` | — |

## media-publications

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/media/:id/publications` | role flag `canManageMedia` | `media.publish` on `media_file` |
| GET | `/api/v1/media/:id/publications` | `player:view` | — |
| DELETE | `/api/v1/media/:id/publications/:destination` | role flag `canManageMedia` | `media.publish.delete` on `media_file` |
| GET | `/api/v1/integrations/media-publishing` | `player:view` | — |
| PATCH | `/api/v1/integrations/media-publishing` | role flag `canManageMedia` | `media.publish.settings.update` on `media_publish_settings` |

## media-upload-tokens

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/media/upload-tokens` | `player:view` | `media.upload_token.mint` on `media_upload_token` |

## media

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/media` | `player:view` | `media.upload` on `media_file` |
| POST | `/api/v1/media/link` | `player:view` | `media.link.create` on `media_file` |
| GET | `/api/v1/media/:id` | `player:view` | — |
| GET | `/api/v1/media/:id/stream` | `player:view` | — |
| DELETE | `/api/v1/media/:id` | signed in | `media.delete` on `media_file` |

## message-templates

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/message-templates` | `player:view` | — |
| POST | `/api/v1/message-templates` | `message_template:manage` | `message_template.create` on `message_template` |
| PATCH | `/api/v1/message-templates/:id` | `message_template:manage` | `message_template.update` on `message_template` |
| DELETE | `/api/v1/message-templates/:id` | `message_template:manage` | `message_template.delete` on `message_template` |

## moderation-actions

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/moderation-actions` | `player:view` | — |
| POST | `/api/v1/players/:playerId/moderation-actions` | signed in | `moderation.action` on `player` |
| POST | `/api/v1/moderation-actions/:id/revert` | `mod:unban`; squad permission `ban` | `moderation.revert` on `player` |

## moderation-bulk

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/moderation-actions/bulk` | signed in | `moderation.bulk_action` on `server` |

## notes-feed

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/notes` | `player:view` | — |
| GET | `/api/v1/notes/authors` | `player:view` | — |
| GET | `/api/v1/notes/export` | `player:view` | — |

## permissions

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/permissions` | `role:view` | — |

## player-alt-candidates

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/alt-candidates` | `player:view_ips` | — |

## player-ban-alt-warning

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/ban-alt-warning` | `player:view` | — |

## player-compare-online

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/compare-online` | `player:view` | — |

## player-coplay

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/coplay` | `player:view` | — |

## player-dossier

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/dossier` | `player:view` | — |

## player-geo-anomalies

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/geo-anomalies` | `player:view` | — |
| GET | `/api/v1/geo-anomalies` | `player:view` | — |

## player-links

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/players/:playerId/links` | `player:view_ips` | `player_link.create` on `player_link` |
| GET | `/api/v1/players/:playerId/links` | `player:view_ips` | — |
| PATCH | `/api/v1/player-links/:linkId` | `player:view_ips` | `player_link.update` on `player_link` |

## player-matches

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/match-summary` | `player:view` | — |

## player-notes

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/notes` | `player:view` | — |
| POST | `/api/v1/players/:playerId/notes` | `player:view` | `player_note.create` on `player_note` |
| PATCH | `/api/v1/notes/:noteId` | `player:view` | `player_note.update` on `player_note` |
| DELETE | `/api/v1/notes/:noteId` | `player:view` | `player_note.delete` on `player_note` |

## player-presence

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/presence` | `player:view` | — |
| GET | `/api/v1/players/:playerId/presence/daily` | `player:view` | — |
| GET | `/api/v1/players/:playerId/primetime` | `player:view` | — |
| GET | `/api/v1/players/online-status` | `player:view` | — |

## player-seed-contribution

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/seed-contribution` | `player:view` | — |

## player-steam-friend-check

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players/:playerId/steam-friend-check` | `player:view` | — |

## player-steam-refresh

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/players/:playerId/steam-refresh` | `player:view` | `player.steam_refresh` on `player` |

## players

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/players` | `player:view` | — |
| GET | `/api/v1/players/search` | `player:view` | — |
| GET | `/api/v1/players/:playerId` | `player:view` | — |
| GET | `/api/v1/players/:playerId/role` | `user:view` | — |
| PUT | `/api/v1/players/:playerId/role` | `user:manage_roles` | `player.role.assign` on `player` |
| DELETE | `/api/v1/players/:playerId/role` | `user:manage_roles` | `player.role.unassign` on `player` |

## public-appeals

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/public/appeals` | self-service session | `appeal.create` on `ban_appeal` |
| GET | `/api/v1/public/appeals/:token` | public | — |

## public-banlist

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/public/banlist` | `banlist:read` | — |

## public-clans

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/public/clans` | public | — |
| GET | `/api/v1/public/clans/:id` | public | — |

## public-media

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/public/media` | public | `media.public_upload` on `media_file` |

## public-stats

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/public/stats` | public | — |
| GET | `/api/v1/public/stats.csv` | public | — |

## report-actions

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/reports/:id/actions` | role flag `canHandleReports` | `report.action` on `report` |
| GET | `/api/v1/reports/:id/actions` | `player:view` | — |
| POST | `/api/v1/reports/:id/notify-reporter` | role flag `canHandleReports` | `report.notify_reporter` on `report` |
| POST | `/api/v1/reports/bulk-resolve` | role flag `canHandleReports` | `report.bulk_resolve` on `player` |

## report-analytics

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/analytics/reports` | role flag `canHandleReports` | — |

## reports

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/reports` | `player:view` | — |
| GET | `/api/v1/reports/:id` | `player:view` | — |
| POST | `/api/v1/reports` | `player:view` | `report.create` on `report` |
| PATCH | `/api/v1/reports/:id` | role flag `canHandleReports` | `report.update` on `report` |

## role-assignments

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/role-assignments` | `user:view` | — |

## role-members

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/roles/:id/members` | `user:view` | — |
| POST | `/api/v1/roles/:id/members` | `user:manage_roles` | `role.member.add` on `role` |
| DELETE | `/api/v1/roles/:id/members/:playerId` | `user:manage_roles` | `role.member.remove` on `role` |
| POST | `/api/v1/roles/:id/members/import` | `user:manage_roles` | `role.member.import` on `role` |
| GET | `/api/v1/roles/:id/members/export` | `user:view` | — |
| POST | `/api/v1/roles/:id/members/bulk-delete` | `user:manage_roles` | `role.member.bulk_remove` on `role` |
| POST | `/api/v1/roles/:id/members/move` | `user:manage_roles` | `role.member.move` on `role` |

## roles

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/roles` | `role:view` | — |
| GET | `/api/v1/roles/:id` | `role:view` | — |
| POST | `/api/v1/roles` | `role:create` | `role.create` on `role` |
| PUT | `/api/v1/roles/:id` | `role:edit` | `role.update` on `role` |
| DELETE | `/api/v1/roles/:id` | `role:delete` | `role.delete` on `role` |

## seasons

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/seasons` | `events:view` | — |
| POST | `/api/v1/seasons` | role flag `canEditRoles` | `season.create` on `season` |
| PATCH | `/api/v1/seasons/:id` | role flag `canEditRoles` | `season.update` on `season` |

## server-archive

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/archive` | `server:view` | — |
| GET | `/api/v1/servers/archive/:id` | `server:view` | — |
| GET | `/api/v1/servers/archive/:id/configs/:filename` | `config:view` | — |
| POST | `/api/v1/servers/archive/:id/restore` | `server:install` | `server.restore` on `server` |
| POST | `/api/v1/servers/:id/restore-configs` | `config:edit` | `server.restore_configs` on `server` |

## server-chat-commands

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/chat-commands` | `server:view` | — |

## server-configs

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/configs` | `server:view` | — |
| GET | `/api/v1/servers/:id/configs/:name` | `server:view` | — |
| PUT | `/api/v1/servers/:id/configs/:name` | `config:edit` | `server.config.write` on `server` |
| GET | `/api/v1/servers/:id/configs/:name/history` | `config:view` | — |
| GET | `/api/v1/servers/:id/configs/:name/versions/:vid` | `config:view` | — |
| GET | `/api/v1/servers/:id/configs/:name/diff` | `config:view` | — |
| GET | `/api/v1/servers/:id/configs/:name/blame` | `config:view` | — |
| POST | `/api/v1/servers/:id/configs/:name/restore/:vid` | `config:rollback` | `server.config.restore` on `server` |
| GET | `/api/v1/servers/:id/configs/drift` | `config:view` | — |
| GET | `/api/v1/servers/:id/configs/:name/drift/diff` | `config:view` | — |
| POST | `/api/v1/servers/:id/configs/:name/drift/accept` | `config:edit` | `server.config.drift_accept` on `server` |
| POST | `/api/v1/servers/:id/configs/:name/drift/revert` | `config:rollback` | `server.config.drift_revert` on `server` |
| POST | `/api/v1/servers/:id/configs/:name/reset-default` | `config:edit` | `server.config.reset_default` on `server` |

## server-force-stop

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/servers/:id/force-stop` | `server:force_stop` | `server.force_stop` on `server` |

## server-install

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/servers/:id/install` | `server:install` | `server.install.started` on `server` |
| GET | `/api/v1/servers/:id/install/progress` | `server:view` | — |
| GET | `/api/v1/servers/:id/install/ws` | `server:view` | — |

## server-log-files

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/logs/files` | `server:download_logs` | — |
| GET | `/api/v1/servers/:id/logs/files/:name/download` | `server:download_logs` | — |

## server-log-source

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/log-source` | `server:view` | — |
| PUT | `/api/v1/servers/:id/log-source` | `server:edit_settings` | `server.log_source.update` on `server` |
| DELETE | `/api/v1/servers/:id/log-source` | `server:edit_settings` | `server.log_source.delete` on `server` |

## server-logs

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/logs/ws` | `server:download_logs` | — |

## server-map-vote

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:serverId/map-vote` | `server:view` | — |
| PUT | `/api/v1/servers/:serverId/map-vote/settings` | squad permission `changemap` | `server.map_vote.settings.write` on `server` |
| PUT | `/api/v1/servers/:serverId/map-vote/candidates` | squad permission `changemap` | `server.map_vote.candidates.write` on `server` |
| GET | `/api/v1/servers/:serverId/map-vote/preview` | `server:view` | — |
| GET | `/api/v1/servers/:serverId/map-vote/versions` | `server:view` | — |
| GET | `/api/v1/servers/:serverId/map-vote/versions/:versionId` | `server:view` | — |
| POST | `/api/v1/servers/:serverId/map-vote/versions/:versionId/restore` | squad permission `changemap` | `server.map_vote.restore` on `server` |
| GET | `/api/v1/servers/:serverId/map-vote/picks` | `server:view` | — |

## server-map

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:serverId/map` | `server:view` | — |
| POST | `/api/v1/servers/:serverId/map/next` | squad permission `changemap` | `server.map.set_next` on `server` |
| POST | `/api/v1/servers/:serverId/map/change` | squad permission `changemap` | `server.map.change` on `server` |
| POST | `/api/v1/servers/:serverId/map/end-match` | squad permission `changemap` | `server.map.end_match` on `server` |

## server-messaging

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/servers/:serverId/broadcast` | squad permission `chat` | `server.broadcast` on `server` |
| POST | `/api/v1/servers/:serverId/squads/:squadId/message` | squad permission `chat` | `server.squad_message` on `server` |
| POST | `/api/v1/servers/:serverId/players/:playerId/message` | squad permission `chat` | `server.player_message` on `server` |

## server-metrics

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/metrics` | `server:view` | — |

## server-rnsquadjs

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/rnsquadjs` | `server:view` | — |
| POST | `/api/v1/servers/:id/rnsquadjs` | `server:stop` | `server.rnsquadjs.cutover` on `server` |

## server-roster

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/roster` | `server:view` | — |

## server-rotation-calendar

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/rotation-schedule` | `server:view` | — |
| POST | `/api/v1/servers/:id/rotation-schedule` | squad permission `changemap` | `server.rotation_schedule.create` on `rotation_schedule` |
| PATCH | `/api/v1/servers/:id/rotation-schedule/:entryId` | squad permission `changemap` | `server.rotation_schedule.update` on `rotation_schedule` |
| DELETE | `/api/v1/servers/:id/rotation-schedule/:entryId` | squad permission `changemap` | `server.rotation_schedule.delete` on `rotation_schedule` |
| PUT | `/api/v1/servers/:id/rotation-profiles` | squad permission `changemap` | `server.rotation_profiles.replace` on `server` |

## server-rotation

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/rotation` | `server:view` | — |
| PUT | `/api/v1/servers/:id/rotation` | squad permission `changemap` | `server.rotation.write` on `server` |

## server-scheduled-tasks

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/scheduled-tasks` | `server:view` | — |
| GET | `/api/v1/servers/:id/scheduled-tasks/history` | `server:view` | — |
| POST | `/api/v1/servers/:id/scheduled-tasks` | signed in | `server.scheduled_task.create` on `scheduled_task` |
| PATCH | `/api/v1/servers/:id/scheduled-tasks/:taskId` | signed in | `server.scheduled_task.update` on `scheduled_task` |
| DELETE | `/api/v1/servers/:id/scheduled-tasks/:taskId` | signed in | `server.scheduled_task.delete` on `scheduled_task` |

## server-seed-notifications

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/seed-subscriptions` | `server:view` | — |
| PUT | `/api/v1/servers/:id/seed-subscription` | `server:view` | `seed.subscription.update` on `server` |
| GET | `/api/v1/servers/:id/seed-call` | `server:view` | — |
| POST | `/api/v1/servers/:id/seed-call` | signed in | `seed.call_sent` on `server` |

## server-seed-schedule

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/seed-schedule` | `server:view` | — |
| GET | `/api/v1/servers/:id/seed-schedule/history` | `server:view` | — |
| POST | `/api/v1/servers/:id/seed-schedule` | signed in | `server.seed_schedule.create` on `seed_schedule` |
| PATCH | `/api/v1/servers/:id/seed-schedule/:entryId` | signed in | `server.seed_schedule.update` on `seed_schedule` |
| DELETE | `/api/v1/servers/:id/seed-schedule/:entryId` | signed in | `server.seed_schedule.delete` on `seed_schedule` |

## server-seeding

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers/:id/seeding` | `server:view` | — |
| PUT | `/api/v1/servers/:id/seeding-settings` | signed in | `server.seeding_settings_update` on `server` |

## server-settings

| Method | Path | Access | Audit |
|---|---|---|---|
| PUT | `/api/v1/servers/:id/settings` | `server:edit_settings` | `server.update_settings` on `server` |
| PATCH | `/api/v1/servers/:id` | `server:edit_settings` | `server.patch` on `server` |

## server-update

| Method | Path | Access | Audit |
|---|---|---|---|
| POST | `/api/v1/servers/:id/update` | `server:update` | `server.game_update` on `server` |

## servers

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/servers` | `server:view` | — |
| GET | `/api/v1/servers/:id` | `server:view` | — |
| GET | `/api/v1/servers/:id/events` | `server:view` | — |
| POST | `/api/v1/servers` | `server:install` | `server.create` on `server` |
| POST | `/api/v1/servers/external` | `server:install` | `server.create_external` on `server` |
| PUT | `/api/v1/servers/:id/external-connection` | `server:edit_settings` | `server.update_external_connection` on `server` |
| DELETE | `/api/v1/servers/:id` | `server:delete` | `server.delete` on `server` |
| POST | `/api/v1/servers/:id/start` | `server:start` | `server.start` on `server` |
| POST | `/api/v1/servers/:id/restart` | `server:restart` | `server.restart` on `server` |
| POST | `/api/v1/servers/:id/reconcile` | `server:restart` | `server.reconcile` on `server` |
| POST | `/api/v1/servers/:id/stop` | `server:stop` | `server.stop` on `server` |

## settings-alt-detection

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/alt-detection` | `player:view_ips` | — |
| PUT | `/api/v1/settings/alt-detection` | `player:manage_alt_detection` | `alt_detection.settings.update` on `alt_detection_settings` |
| POST | `/api/v1/settings/alt-detection/ignored-ips` | `player:manage_alt_detection` | `alt_detection.ignored_ip.create` on `alt_ignored_ip` |
| DELETE | `/api/v1/settings/alt-detection/ignored-ips/:id` | `player:manage_alt_detection` | `alt_detection.ignored_ip.delete` on `alt_ignored_ip` |

## settings-banlist-publication

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/banlist-publication` | role flag `canManageBanSources` | — |
| PUT | `/api/v1/settings/banlist-publication` | role flag `canManageBanSources` | `settings.banlist_publication.update` on `banlist_publication_settings` |

## settings-chat-flags

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/chat-flag-rules` | signed in | — |
| POST | `/api/v1/settings/chat-flag-rules` | role flag `canEditRoles` | `chat_flag_rule.create` on `chat_flag_rule` |
| PATCH | `/api/v1/settings/chat-flag-rules/:id` | role flag `canEditRoles` | `chat_flag_rule.update` on `chat_flag_rule` |
| DELETE | `/api/v1/settings/chat-flag-rules/:id` | role flag `canEditRoles` | `chat_flag_rule.delete` on `chat_flag_rule` |
| POST | `/api/v1/settings/chat-flag-rules/reindex` | role flag `canEditRoles` | `chat_flag_rule.reindex` on `chat_flag_rule` |

## settings-clan-guard

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/clan-guard` | role flag `panelAccess` | — |
| PATCH | `/api/v1/settings/clan-guard` | role flag `canManageClans` | `clan_guard.settings.update` on `clan_guard_settings` |

## settings-coplay

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/coplay` | `player:view` | — |
| PUT | `/api/v1/settings/coplay` | `player:view_ips` | `coplay.settings.update` on `coplay_settings` |

## settings-economy

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/settings/economy` | `player:view` | — |
| PUT | `/api/v1/settings/economy` | signed in | `economy.settings.update` on `economy_settings` |

## setup

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/setup/status` | public | — |
| POST | `/api/v1/setup/complete` | signed in | `setup.complete` on `panel` |

## statistics

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/statistics` | `events:view` | — |

## suspects

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/suspects` | `player:view` | — |

## teamkills

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/moderation/teamkills` | role flag `combatView` | — |
| GET | `/api/v1/players/:playerId/teamkills` | role flag `combatView` | — |

## users

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/users` | `user:view` | — |

## vehicle-catalog

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/vehicle-catalog` | role flag `combatView` | — |
| PUT | `/api/v1/vehicle-catalog/:assetId` | `config:edit` | `vehicle_catalog.upsert` on `vehicle_catalog` |

## vip-subscriptions

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/me/tiers` | self-service session | — |
| GET | `/api/v1/me/bonus-balance` | self-service session | — |
| GET | `/api/v1/me/bonus-transactions` | self-service session | — |
| GET | `/api/v1/me/subscriptions` | self-service session | — |
| POST | `/api/v1/me/purchases` | self-service session | `me.purchase.create` on `player` |
| POST | `/api/v1/me/subscriptions` | self-service session | `me.subscription.create` on `player` |
| DELETE | `/api/v1/me/subscriptions/:id` | self-service session | `me.subscription.cancel` on `vip_subscription` |
| GET | `/api/v1/players/:playerId/subscriptions` | `player:view` | — |
| POST | `/api/v1/players/:playerId/subscriptions` | role flag `canManageEconomy`, `canAssignRoles` | `player.subscription.grant` on `player` |

## vip-tiers

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/vip-tiers` | role flag `canEditRoles` | — |
| POST | `/api/v1/vip-tiers` | role flag `canEditRoles` | `vip_tier.create` on `vip_tier` |
| PUT | `/api/v1/vip-tiers/:id` | role flag `canEditRoles` | `vip_tier.update` on `vip_tier` |
| DELETE | `/api/v1/vip-tiers/:id` | role flag `canEditRoles` | `vip_tier.delete` on `vip_tier` |

## vote-analytics

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/analytics/votes` | `events:view` | — |
| GET | `/api/v1/players/:playerId/vote-stats` | `player:view` | — |

## votes

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/votes` | `events:view` | — |
| GET | `/api/v1/votes/count` | `events:view` | — |
| GET | `/api/v1/votes/:id` | `events:view` | — |

## whitelist-applications

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/public/whitelist/settings` | public | — |
| POST | `/api/v1/public/whitelist/applications` | public | `whitelist.application.create` on `whitelist_application` |
| GET | `/api/v1/whitelist/applications/settings` | `whitelist:view` | — |
| PUT | `/api/v1/whitelist/applications/settings` | `whitelist:edit` | `whitelist.application.settings.update` on `panel_meta` |
| GET | `/api/v1/whitelist/applications` | `whitelist:view` | — |
| PATCH | `/api/v1/whitelist/applications/:id` | `whitelist:edit` | `whitelist.application.review` on `whitelist_application` |

## whitelist

| Method | Path | Access | Audit |
|---|---|---|---|
| GET | `/api/v1/whitelist/settings` | `whitelist:view` | — |
| PUT | `/api/v1/whitelist/settings` | `whitelist:edit` | `whitelist.settings.update` on `panel_meta` |
| POST | `/api/v1/whitelist/members` | `whitelist:edit` | `whitelist.member.add` on `player` |
| DELETE | `/api/v1/whitelist/members/:playerId` | `whitelist:edit` | `whitelist.member.remove` on `player` |
| POST | `/api/v1/whitelist/import` | `whitelist:edit` | `whitelist.import` on `panel_meta` |
| GET | `/api/v1/whitelist/export` | `whitelist:view` | — |
