import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `@squad/shared-config` re-exports Node-only modules (`node:crypto`, `node:stream`, `node:vm`)
 * from its root, so a browser bundle that imports the root fails the webpack build
 * (`UnhandledSchemeError: Reading from "node:crypto"`). Web code imports a subpath such as
 * `@squad/shared-config/bridge-methods` instead; the stand deploy builds the web image and is the
 * only other place this shows up.
 */
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const ROOT_IMPORT = /from\s+'@squad\/shared-config'/;

describe('@squad/shared-config imports in the web app', () => {
  it('never import the package root, which pulls Node-only modules into the browser bundle', () => {
    const offenders: string[] = [];
    for (const entry of readdirSync(SRC_DIR, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
      if (/\.test\.(ts|tsx)$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      if (ROOT_IMPORT.test(readFileSync(file, 'utf8')))
        offenders.push(path.relative(SRC_DIR, file));
    }

    expect(offenders).toEqual([]);
  });
});
