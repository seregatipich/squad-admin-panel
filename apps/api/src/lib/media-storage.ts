import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import type { MediaUploadMimeType } from '@squad/shared-types';

/** Hard cap on a single media upload, in bytes. */
export const MEDIA_MAX_UPLOAD_BYTES = 2 * 1024 ** 3; // 2 GiB

const MIME_EXTENSIONS: Record<MediaUploadMimeType, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

const MAGIC_BYTE_CHECK_LENGTH = 12;

/**
 * Mode of the `<yyyy>` and `<mm>` directories: group-writable, so every api
 * process in the panel group can write and delete files in them whichever uid
 * created the directory (see `media-permissions` in `infrastructure/docker/compose.base.yml`).
 */
const MEDIA_DIRECTORY_MODE = 0o775;

/**
 * ISO-BMFF major brands of HEIF/AVIF still images and image sequences. They
 * share MP4's `ftyp` box, so the box type alone would let such an image through
 * as `video/mp4`; the brand at bytes 8-12 is what image decoders key on.
 */
const IMAGE_ONLY_ISOBMFF_BRANDS = new Set([
  'avif',
  'avis',
  'heic',
  'heix',
  'heim',
  'heis',
  'hevc',
  'hevx',
  'hevm',
  'hevs',
  'mif1',
  'msf1',
]);

/** Thrown when an uploaded stream exceeds `MEDIA_MAX_UPLOAD_BYTES` (or a caller-supplied cap). */
export class MediaSizeLimitExceededError extends Error {
  constructor(maxBytes: number) {
    super(`upload exceeds the ${maxBytes}-byte size limit`);
    this.name = 'MediaSizeLimitExceededError';
  }
}

/** Thrown when the first bytes of an uploaded stream don't match the declared MIME type's file signature. */
export class MediaMagicByteMismatchError extends Error {
  constructor(mimeType: string) {
    super(`file contents do not match the declared mime type ${mimeType}`);
    this.name = 'MediaMagicByteMismatchError';
  }
}

/**
 * Checks the leading bytes of a file against the magic-byte signature for
 * `mimeType`, guarding against a lying `Content-Type`. For `video/mp4` the
 * ISO-BMFF major brand is checked too, so HEIF/AVIF images are not accepted.
 */
function matchesMagicBytes(mimeType: MediaUploadMimeType, header: Buffer): boolean {
  switch (mimeType) {
    case 'image/png':
      return (
        header.length >= 8 &&
        header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      );
    case 'image/jpeg':
      return header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    case 'video/webm':
      return (
        header.length >= 4 &&
        header[0] === 0x1a &&
        header[1] === 0x45 &&
        header[2] === 0xdf &&
        header[3] === 0xa3
      );
    case 'video/mp4':
      // ISO-BMFF: 4-byte box size, "ftyp" at bytes 4-8, major brand at 8-12.
      return (
        header.length >= 8 &&
        header.subarray(4, 8).toString('ascii') === 'ftyp' &&
        !IMAGE_ONLY_ISOBMFF_BRANDS.has(header.subarray(8, 12).toString('ascii'))
      );
    default:
      return false;
  }
}

export interface StoredMediaFile {
  /** Path relative to `baseDir`, e.g. `2026/07/<uuid>.mp4`. Persisted as `media_files.storage_path`. */
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  sha256: string;
}

/**
 * Streams an upload to `<baseDir>/<yyyy>/<mm>/<id><ext>`, computing its SHA-256
 * and size incrementally and validating its magic bytes against `mimeType`.
 * A `<yyyy>` or `<mm>` directory this call creates is made group-writable
 * (`0775`) so another uid in the panel group can delete the file later.
 *
 * On a size-limit breach, magic-byte mismatch or write failure the partial file
 * is removed and the error is thrown after the source stream has been fully
 * drained (so the caller's multipart parser doesn't hang). If the source itself
 * errors, the write stream is closed, the partial file removed and the source's
 * error rethrown.
 *
 * A size breach is detected two ways: more than `maxBytes` bytes arrive, or the
 * source reports `truncated` once drained. The second covers the multipart
 * parser capped at the same size (`limits.fileSize` in `server.ts`): busboy cuts
 * the part at exactly the cap without an error, so the byte count alone would
 * store the truncated file as a success.
 *
 * @throws {MediaSizeLimitExceededError} the upload is larger than `maxBytes`
 *   or was truncated by the multipart parser.
 * @throws {MediaMagicByteMismatchError} the leading bytes don't match `mimeType`.
 * @throws the source's or the filesystem's own error when either stream fails.
 */
export async function storeMediaUpload(params: {
  baseDir: string;
  id: string;
  mimeType: MediaUploadMimeType;
  /** The part's bytes; a busboy file stream also carries `truncated`. */
  source: AsyncIterable<Buffer> & { readonly truncated?: boolean };
  maxBytes?: number;
  now?: Date;
}): Promise<StoredMediaFile> {
  const maxBytes = params.maxBytes ?? MEDIA_MAX_UPLOAD_BYTES;
  const now = params.now ?? new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const extension = MIME_EXTENSIONS[params.mimeType];
  const relativePath = path.posix.join(yyyy, mm, `${params.id}${extension}`);
  const absolutePath = path.join(params.baseDir, yyyy, mm, `${params.id}${extension}`);

  await mkdir(params.baseDir, { recursive: true });
  let directory = params.baseDir;
  for (const segment of [yyyy, mm]) {
    directory = path.join(directory, segment);
    // mkdir's mode is filtered through the umask (022), so only the call that
    // created the directory sets the group bit; an existing one keeps its mode.
    if (await mkdir(directory, { recursive: true })) await chmod(directory, MEDIA_DIRECTORY_MODE);
  }

  const hash = createHash('sha256');
  const writeStream = createWriteStream(absolutePath);
  // Write failures are read back from `writeStream.errored`; the listener only
  // stops them surfacing as an uncaught 'error' event that would crash the API.
  writeStream.on('error', () => {});
  let sizeBytes = 0;
  let headerBuf = Buffer.alloc(0);
  let headerChecked = false;
  let rejection: Error | null = null;

  try {
    for await (const chunk of params.source) {
      sizeBytes += chunk.length;
      rejection ??= writeStream.errored;
      if (rejection) continue; // drain the rest of the part without further processing

      if (sizeBytes > maxBytes) {
        rejection = new MediaSizeLimitExceededError(maxBytes);
        continue;
      }

      if (!headerChecked) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        if (headerBuf.length >= MAGIC_BYTE_CHECK_LENGTH) {
          headerChecked = true;
          if (!matchesMagicBytes(params.mimeType, headerBuf)) {
            rejection = new MediaMagicByteMismatchError(params.mimeType);
            continue;
          }
        }
      }

      hash.update(chunk);
      if (!writeStream.write(chunk) && !writeStream.errored) {
        // `once` rejects if the stream errors while waiting, so a failed write
        // can't park the loop on a 'drain' that never comes.
        await once(writeStream, 'drain');
      }
    }

    if (!rejection && params.source.truncated === true) {
      rejection = new MediaSizeLimitExceededError(maxBytes);
    }

    if (!rejection && !headerChecked && !matchesMagicBytes(params.mimeType, headerBuf)) {
      rejection = new MediaMagicByteMismatchError(params.mimeType);
    }
    rejection ??= writeStream.errored;

    if (!rejection) {
      await new Promise<void>((resolve, reject) => {
        writeStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
      return { relativePath, absolutePath, sizeBytes, sha256: hash.digest('hex') };
    }
  } catch (err) {
    // Source aborted (client disconnect) or the write stream failed: same cleanup as a rejection.
    rejection = err instanceof Error ? err : new Error(String(err));
  }

  writeStream.destroy();
  await finished(writeStream).catch(() => {});
  // Best-effort cleanup: a failing rm must not replace the error that
  // explains why the upload was rejected.
  await rm(absolutePath, { force: true }).catch(() => {});
  throw rejection;
}

/** Resolves a stored `media_files.storage_path` to an absolute path under `baseDir`. */
export function resolveMediaPath(baseDir: string, relativePath: string): string {
  return path.join(baseDir, relativePath);
}
