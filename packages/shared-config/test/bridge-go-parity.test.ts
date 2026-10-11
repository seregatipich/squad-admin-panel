import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_CONFIG_FILES,
  BRIDGE_MAX_FRAME_BYTES,
  BRIDGE_METHODS,
  DEPOT_INIT_IMAGE,
  DEPOT_VOLUME_NAME,
  PANEL_CONFIGS_ROOT,
  PANEL_DATA_ROOT,
  PANEL_SAVED_ROOT,
  SERVER_CONTAINER_REGEX,
  SERVER_IMAGE,
} from '../src/bridge-methods.js';

/**
 * The bridge's allowlist exists twice: in TypeScript (this package, `bridge-client`) and in Go
 * (`apps/bridge`). Nothing generates one from the other, so these tests read the Go source and
 * fail when the two drift apart — an RPC method or constant added on one side only would
 * otherwise surface at runtime as `forbidden`/`unknown method`.
 */
const bridge = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/bridge');
const goSource = (relative: string): string =>
  readFileSync(path.join(bridge, 'internal', relative), 'utf8');

/** `Name = "value"` inside a Go const block. */
function goString(source: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(source);
  if (!match?.[1]) throw new Error(`Go constant ${name} not found`);
  return match[1];
}

describe('bridge allowlist: TypeScript against Go', () => {
  const handlers = goSource('handlers/handlers.go');
  const docker = goSource('validate/docker.go');

  it('dispatches exactly the RPC methods of BRIDGE_METHODS', () => {
    const dispatched = [...handlers.matchAll(/^\s*case "([a-z_]+)":/gm)].map((m) => m[1]);
    expect([...new Set(dispatched)].sort()).toEqual([...BRIDGE_METHODS].sort());
  });

  it('allows the same config files', () => {
    const block = /allowedCfgFiles\s*=\s*map\[string\]struct\{\}\{([^}]*(?:\{\}[^}]*)*)\n\t\}/.exec(
      docker,
    )?.[1];
    const files = [...(block ?? '').matchAll(/"([A-Za-z]+\.cfg)":/g)].map((m) => m[1]);
    expect(files.length).toBeGreaterThan(10);
    expect(files.sort()).toEqual([...ALLOWED_CONFIG_FILES].sort());
  });

  it('shares the data roots, volume and image names', () => {
    expect(goString(docker, 'PanelDataRoot')).toBe(PANEL_DATA_ROOT);
    expect(goString(docker, 'PanelConfigsRoot')).toBe(PANEL_CONFIGS_ROOT);
    expect(goString(docker, 'PanelSavedRoot')).toBe(PANEL_SAVED_ROOT);
    expect(goString(docker, 'DepotVolumeName')).toBe(DEPOT_VOLUME_NAME);
    expect(goString(docker, 'ServerImage')).toBe(SERVER_IMAGE);
    expect(goString(docker, 'DepotInitImage')).toBe(DEPOT_INIT_IMAGE);
  });

  it('recognises the same server container names', () => {
    const goRegex = /serverContainerRegex\s*=\s*regexp\.MustCompile\(`([^`]+)`\)/.exec(docker)?.[1];
    expect(goRegex).toBe(SERVER_CONTAINER_REGEX.source.replaceAll('\\/', '/'));
  });

  it('uses the same frame limit', () => {
    const frame = goSource('rpc/frame.go');
    const shift = /MaxFrame\s*=\s*(\d+)\s*<<\s*(\d+)/.exec(frame);
    expect(Number(shift?.[1]) * 2 ** Number(shift?.[2])).toBe(BRIDGE_MAX_FRAME_BYTES);
  });
});
