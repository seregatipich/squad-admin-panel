/**
 * Vendors the installed `monaco-editor` AMD build into `public/monaco/vs`, so the config
 * editor loads it from our own origin (no CDN, CDN-free CSP). The copy is pruned to what
 * the panel uses (see {@link pruneUnused}); the full bundle is 25 MB.
 *
 * Run before `next dev` and `next build`; pnpm does not run `pre*` scripts, so the call is
 * wired explicitly in the `dev`/`build` scripts.
 *
 * @module scripts/sync-monaco
 */
import { readFileSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET_DIR = path.join(WEB_ROOT, 'public', 'monaco');
const TARGET_VS = path.join(TARGET_DIR, 'vs');
const STAMP = path.join(TARGET_DIR, '.version');
/** Names the pruning rules; bump it when {@link pruneUnused} changes so an existing copy is rebuilt. */
const PRUNE_STAMP = path.join(TARGET_DIR, '.pruned');
const PRUNE_VERSION = 'ini-only-1';

/** Languages the panel's editors open (`ConfigEditorView`, `DriftPanel`, `ConfigHistoryView`). */
const KEPT_LANGUAGES = ['ini'];
/** The only worker kept: the core editor worker every editor needs. */
const CORE_WORKER_ASSET_PREFIX = 'editor.worker-';

/**
 * Locates the installed `monaco-editor` package root and reads its version. Its `package.json`
 * is not importable (the `exports` map hides it), so resolve the entry point and walk up.
 *
 * @returns {{ root: string, version: string }} Package root and version.
 * @throws {Error} If the package root cannot be located.
 */
function resolveMonacoEditor() {
  const require = createRequire(import.meta.url);
  let dir = path.dirname(require.resolve('monaco-editor'));
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.name === 'monaco-editor') return { root: dir, version: pkg.version };
    } catch {
      // not a package root, or unreadable — keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('could not locate the monaco-editor package root');
    dir = parent;
  }
}

/**
 * Removes what the panel never loads from the vendored copy: the css/html/json/typescript
 * language workers (keeping the core editor worker and the wrapper modules `editor.main`
 * needs), `nls/lang` translations, and every basic-language grammar except
 * {@link KEPT_LANGUAGES}.
 *
 * @param {string} vsDir The vendored `vs` directory.
 * @returns {Promise<number>} How many files and directories were removed.
 */
async function pruneUnused(vsDir) {
  const doomed = [path.join(vsDir, 'nls', 'lang')];
  for (const dir of await readdir(path.join(vsDir, 'language'))) {
    for (const name of await readdir(path.join(vsDir, 'language', dir))) {
      if (name.endsWith('.worker.js')) doomed.push(path.join(vsDir, 'language', dir, name));
    }
  }
  for (const name of await readdir(path.join(vsDir, 'assets'))) {
    const isLanguageWorker =
      name.includes('.worker-') && !name.startsWith(CORE_WORKER_ASSET_PREFIX);
    if (isLanguageWorker) doomed.push(path.join(vsDir, 'assets', name));
  }
  const contribution = await readFile(
    path.join(vsDir, 'basic-languages', 'monaco.contribution.js'),
    'utf8',
  );
  for (const [, chunk] of contribution.matchAll(/\(\["\.\.\/([^"]+)"\]/g)) {
    const kept = KEPT_LANGUAGES.some((language) => chunk.startsWith(`${language}-`));
    if (!kept) doomed.push(path.join(vsDir, `${chunk}.js`));
  }
  await Promise.all(doomed.map((target) => rm(target, { recursive: true, force: true })));
  return doomed.length;
}

/**
 * Copies the installed monaco AMD bundle into `public/monaco/vs`, skipping when the
 * vendored version already matches.
 *
 * @returns {Promise<void>}
 */
async function syncMonaco() {
  const { root, version } = resolveMonacoEditor();

  const vendored = await readFile(STAMP, 'utf8').catch(() => null);
  const prunedWith = await readFile(PRUNE_STAMP, 'utf8').catch(() => null);
  if (vendored?.trim() === version && prunedWith?.trim() === PRUNE_VERSION) {
    console.log(`monaco-editor@${version} already vendored in public/monaco/vs`);
    return;
  }

  await rm(TARGET_DIR, { recursive: true, force: true });
  await mkdir(TARGET_DIR, { recursive: true });
  await cp(path.join(root, 'min', 'vs'), TARGET_VS, { recursive: true });
  const removed = await pruneUnused(TARGET_VS);
  await writeFile(STAMP, `${version}\n`, 'utf8');
  await writeFile(PRUNE_STAMP, `${PRUNE_VERSION}\n`, 'utf8');
  console.log(
    `vendored monaco-editor@${version} into public/monaco/vs (pruned ${removed} entries)`,
  );
}

await syncMonaco();
