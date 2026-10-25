/**
 * Converts the decoded client textures of a build plan into the files of `apps/web/public`.
 *
 * Usage: node build-icons.mjs <build-plan.tsv> <apps/web/public> <results.tsv>
 * Plan columns: folder, slug, PNG, mode (`lossless` webp, `q85` webp, `png`), texture, action, asset, container, decoded sha256, pixel format.
 * Lossless output is checked pixel by pixel against the source before it is written.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// sharp is not a dependency of the workspace: SHARP_DIR is a folder from which `require('sharp')` resolves (see game-assets.md).
const require = createRequire(`${process.env.SHARP_DIR}/`);
const sharp = require('sharp');
const [planFile, repoPublic, resultFile] = process.argv.slice(2);
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const rgba = async (input) => await sharp(input).ensureAlpha().raw().toBuffer();
const results = [];
for (const line of readFileSync(planFile, 'utf8').trim().split('\n')) {
  const [dir, slug, png, mode, texture, action, asset, container, srcSha] = line.split('\t');
  const src = readFileSync(png);
  const pipeline = sharp(src);
  const ext = mode === 'png' ? 'png' : 'webp';
  const webp = await (mode === 'png'
    ? pipeline.png({ compressionLevel: 9 })
    : mode === 'lossless'
      ? pipeline.webp({ lossless: true })
      : pipeline.webp({ quality: 85 })
  ).toBuffer();
  if (mode === 'lossless' || mode === 'png') {
    const [a, b] = await Promise.all([rgba(src), rgba(webp)]);
    for (let i = 0; i < a.length; i += 4) {
      if (
        a[i + 3] !== b[i + 3] ||
        (a[i + 3] !== 0 && (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]))
      )
        throw new Error(`lossy round trip for ${slug} at pixel ${i / 4}`);
    }
  }
  mkdirSync(`${repoPublic}/${dir}`, { recursive: true });
  writeFileSync(`${repoPublic}/${dir}/${slug}.${ext}`, webp);
  const meta = await sharp(webp).metadata();
  results.push(
    [
      dir,
      slug,
      action,
      texture,
      asset,
      container,
      srcSha,
      sha256(webp),
      `${meta.width}x${meta.height}`,
      mode,
    ].join('\t'),
  );
}
writeFileSync(resultFile, `${results.join('\n')}\n`);
console.log(results.length, 'written');
