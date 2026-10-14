# API

No HTTP API of its own. The reward is configured through `GET`/`PUT /api/v1/settings/economy`: `seed_reward_threshold_hours_per_month` (0 to 720, must be above 0 when a role is set, else 422 `seed_reward_threshold_required`) and `seed_reward_role_id` (role UUID, or `null` to disable). Saving rejects missing roles and roles with `panel_access=true` (422); changing either field requires `can_edit_roles`.
