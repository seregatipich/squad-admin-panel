/**
 * Compares every `.png` or `.webp` of a repository folder with the client texture of the same name
 * (case, separators and a leading `T_` ignored), on the alpha channel.
 *
 * Usage: node compare-icons.mjs <repository folder> <folder with the decoded PNG textures>
 * Output, one row per icon: slug, texture, IDENTICAL or DIFF, mean alpha difference, 99.9th percentile, maximum
 * (`NO-CLIENT-TEXTURE` when no texture has the name).
 */

import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// sharp is not a dependency of the workspace: SHARP_DIR is a folder from which `require('sharp')` resolves (see game-assets.md).
const require = createRequire(`${process.env.SHARP_DIR}/`);
const sharp = require('sharp');
const [repoDir, texRoot] = process.argv.slice(2);
const key = (n) =>
  n
    .toLowerCase()
    .replace(/^t_/, '')
    .replace(/[^a-z0-9]/g, '');
const walk = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(path.join(d, e.name))
      : e.name.endsWith('.png')
        ? [path.join(d, e.name)]
        : [],
  );
const textures = new Map();
for (const f of walk(texRoot)) {
  const k = key(path.basename(f, '.png'));
  (textures.get(k) ?? textures.set(k, []).get(k)).push(f);
}
const raw = async (f) => {
  const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
};
const rows = [];
for (const f of readdirSync(repoDir)
  .filter((n) => n.endsWith('.webp'))
  .sort()) {
  const slug = f.replace('.webp', '');
  const cands = textures.get(key(slug));
  if (!cands) {
    rows.push([slug, 'NO-CLIENT-TEXTURE']);
    continue;
  }
  const a = await raw(path.join(repoDir, f));
  for (const c of cands) {
    const b = await raw(c);
    if (a.w !== b.w || a.h !== b.h) {
      rows.push([slug, path.relative(texRoot, c), 'SIZE', `${a.w}x${a.h}`, `${b.w}x${b.h}`]);
      continue;
    }
    const diffs = [];
    let sum = 0,
      exact = true;
    for (let i = 3; i < a.data.length; i += 4) {
      const d = Math.abs(a.data[i] - b.data[i]);
      diffs.push(d);
      sum += d;
      if (d) exact = false;
    }
    diffs.sort((x, y) => x - y);
    rows.push([
      slug,
      path.relative(texRoot, c),
      exact ? 'IDENTICAL' : 'DIFF',
      (sum / diffs.length).toFixed(3),
      diffs[Math.floor(diffs.length * 0.999)],
      diffs[diffs.length - 1],
    ]);
  }
}
console.log(rows.map((r) => r.join('\t')).join('\n'));
