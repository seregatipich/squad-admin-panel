import { rm } from 'node:fs/promises';
import type { DatabaseClient } from '@squad/db';
import { type MediaFileRow, mediaFiles, type NewMediaFile } from '@squad/db/schema';
import type { MediaFileResponse } from '@squad/shared-types';
import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { resolveMediaPath, type StoredMediaFile } from './media-storage.js';

type MediaTx = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

/**
 * Takes the per-`storage_path` advisory lock inside `tx`. Every writer that
 * points a row at stored bytes, or decides they are unreferenced, holds it:
 * the upload dedup here, {@link softDeleteMedia}, and the public upload route.
 */
async function lockStoragePath(tx: MediaTx, storagePath: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${storagePath}))`);
}

/** True while an active (not soft-deleted) row other than `exceptId` references `storagePath`. */
async function storagePathInUse(
  tx: MediaTx,
  storagePath: string,
  exceptId?: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: mediaFiles.id })
    .from(mediaFiles)
    .where(
      and(
        eq(mediaFiles.storagePath, storagePath),
        isNull(mediaFiles.deletedAt),
        exceptId ? ne(mediaFiles.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Records freshly stored upload bytes as a `media_files` row, reusing the
 * bytes of an active row with the same SHA-256 instead of keeping a second
 * copy on disk.
 *
 * The dedup candidate is re-checked under its storage-path lock, so a concurrent
 * release or delete of that row cannot remove the file the new row is about to
 * reference. The just-written file is removed only after the insert commits
 * (dedup) or when the insert fails.
 *
 * @param db - Database client.
 * @param baseDir - `MEDIA_STORAGE_DIR` the upload was written under.
 * @param stored - Result of `storeMediaUpload` for this upload.
 * @param values - Row columns other than the storage/hash/size fields.
 * @returns The inserted row and whether it reuses another row's bytes.
 * @throws Whatever the insert throws, after removing the uploaded file.
 */
export async function insertUploadedMedia(
  db: DatabaseClient,
  baseDir: string,
  stored: StoredMediaFile,
  values: Omit<NewMediaFile, 'storagePath' | 'sha256' | 'sizeBytes'>,
): Promise<{ row: MediaFileRow; deduped: boolean }> {
  let result: { row: MediaFileRow; deduped: boolean };
  try {
    result = await db.transaction(async (tx) => {
      const candidates = await tx
        .select({ storagePath: mediaFiles.storagePath })
        .from(mediaFiles)
        .where(
          and(
            eq(mediaFiles.sha256, stored.sha256),
            isNull(mediaFiles.deletedAt),
            isNotNull(mediaFiles.storagePath),
          ),
        )
        .limit(1);
      let dedupPath = candidates[0]?.storagePath ?? null;
      if (dedupPath) {
        await lockStoragePath(tx, dedupPath);
        if (!(await storagePathInUse(tx, dedupPath))) dedupPath = null;
      }
      const inserted = await tx
        .insert(mediaFiles)
        .values({
          ...values,
          sha256: stored.sha256,
          sizeBytes: stored.sizeBytes,
          storagePath: dedupPath ?? stored.relativePath,
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error('media_files insert returned no row');
      return { row, deduped: dedupPath !== null };
    });
  } catch (err) {
    await rm(stored.absolutePath, { force: true });
    throw err;
  }
  if (result.deduped) await rm(resolveMediaPath(baseDir, stored.relativePath), { force: true });
  return result;
}

/**
 * Soft-deletes a media row and frees its bytes when no other active row
 * still references them (dedup shares one file between rows).
 *
 * @param db - Database client.
 * @param baseDir - `MEDIA_STORAGE_DIR`.
 * @param row - The active row to delete.
 * @returns Whether the file on disk was removed.
 */
export async function softDeleteMedia(
  db: DatabaseClient,
  baseDir: string,
  row: Pick<MediaFileRow, 'id' | 'storagePath'>,
): Promise<boolean> {
  const { storagePath } = row;
  const releasable = await db.transaction(async (tx) => {
    if (storagePath) await lockStoragePath(tx, storagePath);
    await tx.update(mediaFiles).set({ deletedAt: new Date() }).where(eq(mediaFiles.id, row.id));
    if (!storagePath) return false;
    return !(await storagePathInUse(tx, storagePath, row.id));
  });
  if (!releasable || !storagePath) return false;
  // A missing file is fine: the database no longer references the bytes.
  await rm(resolveMediaPath(baseDir, storagePath), { force: true });
  return true;
}

export function serializeMediaFile(row: MediaFileRow): MediaFileResponse {
  return {
    id: row.id,
    uploader_player_id: row.uploaderPlayerId,
    upload_token_id: row.uploadTokenId,
    kind: row.kind as MediaFileResponse['kind'],
    original_filename: row.originalFilename,
    mime_type: row.mimeType,
    size_bytes: row.sizeBytes,
    sha256: row.sha256,
    external_url: row.externalUrl,
    title: row.title,
    description: row.description,
    created_at: row.createdAt.toISOString(),
    deleted_at: row.deletedAt?.toISOString() ?? null,
  };
}

export async function loadActiveMediaFile(
  db: DatabaseClient,
  id: string,
): Promise<MediaFileRow | null> {
  const rows = await db
    .select()
    .from(mediaFiles)
    .where(and(eq(mediaFiles.id, id), isNull(mediaFiles.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}
