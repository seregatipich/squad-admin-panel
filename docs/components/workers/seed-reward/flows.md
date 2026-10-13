# Flows

## Reconcile rewards

1. Resolve the inclusive 30-day UTC window ending today.
2. Read the threshold and reward role; stop when no role is set or the threshold is 0 (it would qualify everyone), or when the role grants panel access.
3. Sum seed seconds per player; in a transaction grant at or above the threshold to players with no role, and revoke below it from players whose reward role was granted automatically.
4. Write one system audit row per changed player, revoke their sessions, enqueue one Admins.cfg sync batch.

A manually assigned role (Owner, staff, VIP, time-bounded grant) is never touched. A reward role counts as automatic when `players.role_comment = 'seed-reward'`, or when it has neither a comment nor an expiry (grants made before the marker existed); so staff who assign the reward role itself with neither are indistinguishable from an automatic grant. A manual role assigned after a grant is not removed when the player falls below the threshold.
