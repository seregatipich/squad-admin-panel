/**
 * No worker may fall back to the host bridge's real socket on its own (#209).
 * A worker started by hand on the bridge host against a test database must not
 * reach the host, so every one resolves its socket through
 * `resolveBridgeSocket` from `@squad/shared-config`, which hands out the real
 * path only to a production process. This pins that no source file hardcodes
 * the real path as a fallback again.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { BRIDGE_SOCKET_DEFAULT } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '../src');

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(absolute);
    return entry.name.endsWith('.ts') ? [absolute] : [];
  });
}

describe('bridge socket default (#209)', () => {
  it('no worker source names the real bridge socket path', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      readFileSync(file, 'utf8').includes(BRIDGE_SOCKET_DEFAULT),
    );
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([]);
  });

  it('every worker that opens a BridgeClient resolves its socket through resolveBridgeSocket', () => {
    const clients = sourceFiles(SRC).filter((file) =>
      readFileSync(file, 'utf8').includes('new BridgeClient('),
    );
    expect(clients.length).toBeGreaterThan(0);
    const unresolved = clients.filter(
      (file) => !readFileSync(file, 'utf8').includes('resolveBridgeSocket('),
    );
    expect(unresolved.map((file) => path.relative(SRC, file))).toEqual([]);
  });
});
