import { describe, expect, it } from 'vitest';

import LeaderboardsPage from './page';

describe('LeaderboardsPage', () => {
  it('is a valid React component', () => {
    expect(LeaderboardsPage).toBeDefined();
    expect(typeof LeaderboardsPage).toBe('function');
  });
});
