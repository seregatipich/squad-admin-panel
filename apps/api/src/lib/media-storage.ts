import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import type { MediaUploadMimeType } from '@squad/shared-types';

/** Hard cap on a single media upload, in bytes. Resumable/chunked upload is out of scope for VIDEO-1. */
export const MEDIA_MAX_UPLOAD_BYTES = 2 * 1024 ** 3; // 2 GiB

const MIME_EXTENSIONS: Record<MediaUploadMimeType, string> = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

const MAGIC_BYTE_CHECK_LENGTH = 12;

/**
 * Mode of the `<yyyy>` and `<mm>` directories: group-writable, because
 * worker-media-publisher runs as another uid in the panel group and deletes the
 * files it has published, which needs write access to their directory (#157).
 */
const MEDIA_DIRECTORY_MODE = 0o775;

/**
 * ISO-BMFF major brands of HEIF/AVIF still images and image sequences. They
 * share MP4's `ftyp` box, so the box type alone lets such an image through as
 * `video/mp4`; the brand at bytes 8-12 is what image decoders (libheif via
 * sharp) key on, so these are refused outright (#22).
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
 * `mimeType`. Guards against a client lying about `Content-Type` (or a
 * corrupted upload) for the four allowlisted formats. For `video/mp4` the
 * ISO-BMFF major brand is checked too, so HEIF/AVIF images are not accepted
 * as video.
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
      // An MP4/ISO-BMFF file starts with a 4-byte box size followed by the
      // ASCII box type "ftyp" at bytes 4-8, then the major brand at 8-12,
      // which must not name a HEIF/AVIF image.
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
 * (`0775`) so worker-media-publisher can delete the file once it is published.
 *
 * On a size-limit breach, magic-byte mismatch or write failure (ENOSPC,
 * EACCES, …), the partially-written file is removed and the corresponding
 * error is thrown after the source stream has been fully drained (so the
 * caller's multipart parser doesn't hang waiting for more of a part we've
 * already decided to reject). If the source itself errors — the client
 * aborting the upload — the write stream is closed, the partial file removed
 * and the source's error rethrown.
 *
 * A size breach is detected two ways: more than `maxBytes` bytes arrive, or
 * the source reports `truncated` once drained. The second covers a multipart
 * parser capped at the same size (`server.ts` registers
 * `limits.fileSize: MEDIA_MAX_UPLOAD_BYTES`): busboy then cuts the part at
 * exactly the cap and ends the stream without an error, so the byte count
 * alone would store the truncated file as a success (#36).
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
    // mkdir's mode is filtered through the process umask (022), so only the
    // call that actually created the directory sets the group bit afterwards;
    // an existing one keeps whatever owner and mode it has.
    if (await mkdir(directory, { recursive: true })) await chmod(directory, MEDIA_DIRECTORY_MODE);
  }

  const hash = createHash('sha256');
  const writeStream = createWriteStream(absolutePath);
  // Write failures (ENOSPC, EACCES, EISDIR) are read back from
  // `writeStream.errored`; the listener only keeps them from surfacing as an
  // uncaught 'error' event that would take the whole API process down (#37).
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
        // `once` rejects if the stream errors while we wait, so a failed
        // write can't leave the loop parked on a 'drain' that never comes.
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
    // The source aborted (client disconnect → ERR_STREAM_PREMATURE_CLOSE) or
    // the write stream failed: fall through to the same cleanup as a rejection.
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
