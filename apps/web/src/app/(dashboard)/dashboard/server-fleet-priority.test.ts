import { describe, expect, it } from 'vitest';
import {
  fleetEmphasizesFeatured,
  isFeaturedServerStatus,
  partitionFleetForDashboard,
} from './server-fleet-priority';
import type { ServerRow } from './types';

function row(status: string, id = 's1'): ServerRow {
  return {
    id,
    display_name: id,
    slug: id,
    status,
    player_count: null,
    rcon_state: null,
    last_poll_at: null,
  };
}

describe('server-fleet-priority', () => {
  it('treats running and transitional states as featured', () => {
    expect(isFeaturedServerStatus('running')).toBe(true);
    expect(isFeaturedServerStatus('starting')).toBe(true);
    expect(isFeaturedServerStatus('stopped')).toBe(false);
    expect(isFeaturedServerStatus('ready')).toBe(false);
  });

  it('emphasizes featured servers only when the fleet has at least one', () => {
    expect(fleetEmphasizesFeatured([row('stopped', 'a'), row('ready', 'b')])).toBe(false);
    expect(fleetEmphasizesFeatured([row('running', 'a'), row('stopped', 'b')])).toBe(true);
  });

  it('partitions deprioritized servers when emphasis is on', () => {
    const parts = partitionFleetForDashboard([row('running', 'a'), row('stopped', 'b')]);
    expect(parts.emphasizeFeatured).toBe(true);
    expect(parts.featured.map((s) => s.id)).toEqual(['a']);
    expect(parts.deprioritized.map((s) => s.id)).toEqual(['b']);
  });

  it('keeps equal priority when every server is stopped', () => {
    const parts = partitionFleetForDashboard([row('stopped', 'a'), row('stopped', 'b')]);
    expect(parts.emphasizeFeatured).toBe(false);
    expect(parts.featured).toHaveLength(0);
    expect(parts.deprioritized).toHaveLength(0);
  });
});
