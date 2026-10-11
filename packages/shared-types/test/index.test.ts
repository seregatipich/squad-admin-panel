import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as root from '../src/index.js';

describe('shared-types index re-exports', () => {
  it('re-exports every runtime export of every source module, as the same binding', async () => {
    const modules = readdirSync(new URL('../src/', import.meta.url))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== 'index.ts')
      .map((file) => file.slice(0, -'.ts'.length));
    expect(modules.length).toBeGreaterThan(0);

    for (const name of modules) {
      const module = (await import(`../src/${name}.ts`)) as Record<string, unknown>;
      for (const [key, value] of Object.entries(module)) {
        expect(
          (root as Record<string, unknown>)[key],
          `${key} from ${name}.ts is not re-exported by index.ts`,
        ).toBe(value);
      }
    }
  });

  it('re-exports event schemas and helpers', () => {
    expect(Array.isArray(root.EVENT_TYPES)).toBe(true);
    expect(root.STREAM_NAME.eventsServer('abc')).toBe('events:server:abc');
    expect(root.STREAM_NAME.eventsGlobal()).toBe('events:global');
    expect(root.STREAM_NAME.eventsDlq()).toBe('events:dlq');
    expect(root.DEDUP_KEY('players-projector:v1', 'evt-1')).toBe(
      'dedup:players-projector:v1:evt-1',
    );
    expect(root.DEDUP_TTL_SECONDS).toBe(86_400);
  });

  it('re-exports plugin manifest schema and permission helpers', () => {
    expect(root.PLUGIN_PERMISSIONS).toEqual(['events:read', 'events:payload']);
  });

  it('re-exports rcon command queue contract', () => {
    expect(root.RCON_COMMAND_STREAM_PREFIX).toBe('rcon:commands:');
    expect(root.RCON_COMMAND_GROUP).toBe('worker-rcon:commands:v1');
    expect(root.RCON_COMMAND_RESULT_PREFIX).toBe('rcon:command-result:');
    expect(root.rconCommandStream('srv-1')).toBe('rcon:commands:srv-1');
    expect(root.rconCommandResultKey('req-1')).toBe('rcon:command-result:req-1');
    expect(root.RCON_OPERATOR_COMMANDS).toEqual([
      'AdminBan',
      'AdminBroadcast',
      'AdminChangeLayer',
      'AdminEndMatch',
      'AdminKick',
      'AdminReloadServerConfig',
      'AdminSetNextLayer',
      'AdminWarn',
    ]);
  });

  it('re-exports the squad crowns contract', () => {
    expect(root.squadCrownsKey('srv-1')).toBe('rcon:squad-crowns:srv-1');
  });
});
