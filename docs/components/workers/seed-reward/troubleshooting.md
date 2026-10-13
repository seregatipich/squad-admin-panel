# Troubleshooting

- **Rewards do not change:** check `worker:heartbeat:seed-reward`, then `seed_reward.run_failed` diagnostics. Confirm the reward role is set and has no panel access, the threshold is above 0, `player_daily_presence.seed_seconds` has rows in the last 30 UTC days, and the player holds no other role (it blocks the reward).
- **Admins.cfg does not update:** this worker only enqueues sync events; check `worker-config-sync` and the `events:admins-cfg-sync:{serverId}` stream.
