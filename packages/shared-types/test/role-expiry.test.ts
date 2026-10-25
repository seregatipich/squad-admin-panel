import { describe, expect, it } from 'vitest';
import { roleExpirySettingsResponse } from '../src/role-expiry.js';

const settings = {
  windows_days: [7, 3, 1],
  warn_in_game: true,
  updated_at: null,
  updated_by_player_id: null,
};

describe('roleExpirySettingsResponse', () => {
  it('accepts the server shape and strips unknown keys', () => {
    const parsed = roleExpirySettingsResponse.parse({ ...settings, future_field: 1 });
    expect(parsed).toEqual(settings);
  });

  it('rejects a response missing a setting', () => {
    const { warn_in_game: _omitted, ...incomplete } = settings;
    expect(roleExpirySettingsResponse.safeParse(incomplete).success).toBe(false);
  });
});
