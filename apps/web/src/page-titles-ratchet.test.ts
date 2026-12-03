import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Ratchet for WCAG 2.4.2 (page titled): every route must set its own tab
 * title, otherwise the whole panel shares the root layout's default and a
 * screen-reader user cannot tell tabs or history entries apart.
 *
 * A page is covered when it exports `metadata` / `generateMetadata` itself, or
 * when a `layout.tsx` in the same directory does (client pages cannot export
 * metadata, so they get such a sibling layout — see `lib/page-title.ts`).
 */
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'app');

/** `/` only redirects (to /login, /me or /dashboard), so it never renders a document. */
const REDIRECT_ONLY_PAGES = new Set(['page.tsx']);

const EXPORTS_METADATA = /export\s+(const\s+metadata\b|(async\s+)?function\s+generateMetadata\b)/;

function appFiles(fileName: string): string[] {
  return readdirSync(APP_DIR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === fileName)
    .map((entry) => path.relative(APP_DIR, path.join(entry.parentPath, entry.name)));
}

function read(relativePath: string): string {
  return readFileSync(path.join(APP_DIR, relativePath), 'utf8');
}

function exportsMetadata(relativePath: string): boolean {
  return existsSync(path.join(APP_DIR, relativePath)) && EXPORTS_METADATA.test(read(relativePath));
}

describe('page titles', () => {
  it('finds the pages it is supposed to guard', () => {
    // 55 pages after the archive, backup, message-templates and Discord pages were deleted.
    expect(appFiles('page.tsx').length).toBeGreaterThan(50);
  });

  it('gives every page its own title', () => {
    const untitled = appFiles('page.tsx')
      .filter((page) => !REDIRECT_ONLY_PAGES.has(page))
      .filter((page) => {
        const layout = path.join(path.dirname(page), 'layout.tsx');
        return !exportsMetadata(page) && !exportsMetadata(layout);
      });

    expect(
      untitled,
      'add `export const metadata = pageTitle(<key>)` (server page) or a sibling layout.tsx (client page)',
    ).toEqual([]);
  });

  it('never exports metadata from a client component, which Next rejects at build time', () => {
    const offenders = [...appFiles('page.tsx'), ...appFiles('layout.tsx')].filter(
      (file) => exportsMetadata(file) && /^\s*['"]use client['"]/.test(read(file)),
    );

    expect(offenders).toEqual([]);
  });

  it('leaves the application name to the root title template', () => {
    const suffixed = [...appFiles('page.tsx'), ...appFiles('layout.tsx')].filter((file) =>
      /—\s*Squad Admin Panel/.test(read(file)),
    );

    expect(suffixed).toEqual([]);
  });
});
