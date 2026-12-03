'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TimecodeForm } from '@/components/TimecodeForm';
import { Button, InlineBanner } from '@/components/ui';
import { apiFetch, apiSend, describeHttpError } from '@/lib/api';
import { isFeatureEnabled } from '@/lib/features';
import {
  formatTimecode,
  type MediaTimecode,
  seekAndPlay,
  sortTimecodes,
  type TimecodeDraft,
  toTimecodeOffset,
} from '@/lib/timecodes';
import { useApiResource } from '@/lib/use-polled-resource';

interface TimecodeListResponse {
  items: MediaTimecode[];
}

/** Which form is open: none, the add form, or the edit form of one timecode. */
type Editing =
  | { mode: 'none' }
  | { mode: 'add'; initial: TimecodeDraft }
  | { mode: 'edit'; id: string };

/** Accepts a body only when `items` is an array, so a malformed answer fails the load instead of the render. */
function parseTimecodeList(body: unknown): TimecodeListResponse | null {
  if (!body || typeof body !== 'object') return null;
  const { items } = body as { items?: unknown };
  return Array.isArray(items) ? { items: items as MediaTimecode[] } : null;
}

function timecodesUrl(mediaId: string): string {
  return `/api/v1/media/${encodeURIComponent(mediaId)}/timecodes`;
}

/**
 * A stored evidence video with its timecodes (`/api/v1/media/:id/timecodes`).
 * Clicking a timecode seeks the video there and plays it. Any viewer may add a
 * timecode — the form starts at the current playback position — and the author
 * of a timecode or a `can_manage_media` holder (`can_edit` from the API) may
 * change or delete it.
 *
 * @param initialTimecodes Timecodes embedded in the caller's listing (the player
 *   card's media list). Without them the component loads them itself.
 * @param compact Smaller player for narrow evidence tiles.
 */
export function VideoWithTimecodes(props: VideoWithTimecodesProps) {
  // No media, stream or timecodes routes in garnison-backend yet (`playerEvidence` flag).
  return isFeatureEnabled('playerEvidence') ? <VideoWithTimecodesBody {...props} /> : null;
}

interface VideoWithTimecodesProps {
  mediaId: string;
  initialTimecodes?: MediaTimecode[];
  compact?: boolean;
}

function VideoWithTimecodesBody({
  mediaId,
  initialTimecodes,
  compact = false,
}: {
  mediaId: string;
  initialTimecodes?: MediaTimecode[];
  compact?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const loaded = useApiResource<TimecodeListResponse>(
    initialTimecodes ? null : timecodesUrl(mediaId),
    { parse: parseTimecodeList },
  );
  const [timecodes, setTimecodes] = useState<MediaTimecode[] | null>(
    initialTimecodes ? sortTimecodes(initialTimecodes) : null,
  );
  const [editing, setEditing] = useState<Editing>({ mode: 'none' });
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (initialTimecodes) setTimecodes(sortTimecodes(initialTimecodes));
  }, [initialTimecodes]);
  useEffect(() => {
    if (loaded.data) setTimecodes(sortTimecodes(loaded.data.items));
  }, [loaded.data]);

  const duration = videoRef.current?.duration ?? Number.NaN;

  const openAdd = () => {
    setActionError(null);
    setEditing({
      mode: 'add',
      initial: { offset_seconds: toTimecodeOffset(videoRef.current?.currentTime ?? 0), note: '' },
    });
  };

  const create = useCallback(
    async (draft: TimecodeDraft) => {
      try {
        const created = await apiFetch<MediaTimecode>(timecodesUrl(mediaId), {
          method: 'POST',
          json: draft,
        });
        setTimecodes((current) => sortTimecodes([...(current ?? []), created]));
        setEditing({ mode: 'none' });
        setActionError(null);
      } catch (error) {
        setActionError(`Не удалось добавить таймкод: ${describeHttpError(error)}`);
      }
    },
    [mediaId],
  );

  const update = useCallback(
    async (id: string, draft: TimecodeDraft) => {
      try {
        const updated = await apiFetch<MediaTimecode>(
          `${timecodesUrl(mediaId)}/${encodeURIComponent(id)}`,
          { method: 'PATCH', json: draft },
        );
        setTimecodes((current) =>
          sortTimecodes((current ?? []).map((t) => (t.id === id ? updated : t))),
        );
        setEditing({ mode: 'none' });
        setActionError(null);
      } catch (error) {
        setActionError(`Не удалось сохранить таймкод: ${describeHttpError(error)}`);
      }
    },
    [mediaId],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await apiSend(`${timecodesUrl(mediaId)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
        setTimecodes((current) => (current ?? []).filter((t) => t.id !== id));
        setActionError(null);
      } catch (error) {
        setActionError(`Не удалось удалить таймкод: ${describeHttpError(error)}`);
      }
    },
    [mediaId],
  );

  return (
    <div className="mt-2 space-y-2">
      {/* biome-ignore lint/a11y/useMediaCaption: evidence clips have no authored captions */}
      <video
        ref={videoRef}
        controls
        src={`/api/v1/media/${encodeURIComponent(mediaId)}/stream`}
        className={
          compact ? 'max-h-40 rounded-ctl border border-line' : 'max-h-64 w-full rounded-ctl'
        }
      />

      {loaded.errorMessage && !timecodes ? (
        <p className="text-xs text-ink-3">Таймкоды не загрузились: {loaded.errorMessage}</p>
      ) : null}

      {timecodes && timecodes.length > 0 ? (
        <ul aria-label="Таймкоды" className="space-y-1">
          {timecodes.map((timecode) =>
            editing.mode === 'edit' && editing.id === timecode.id ? (
              <li key={timecode.id}>
                <TimecodeForm
                  initial={timecode}
                  durationSeconds={duration}
                  submitLabel="Сохранить"
                  onSubmit={(draft) => update(timecode.id, draft)}
                  onCancel={() => setEditing({ mode: 'none' })}
                />
              </li>
            ) : (
              <li key={timecode.id} className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => seekAndPlay(videoRef.current, timecode.offset_seconds)}
                  className="rounded-xs font-mono text-accent hover:brightness-110 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
                  aria-label={`Перейти к ${formatTimecode(timecode.offset_seconds)}: ${timecode.note}`}
                >
                  {formatTimecode(timecode.offset_seconds)}
                </button>
                <span className="min-w-0 flex-1 break-words text-ink">{timecode.note}</span>
                {timecode.can_edit ? (
                  <span className="flex gap-1">
                    <Button
                      size="sm"
                      variant="plain"
                      onClick={() => {
                        setActionError(null);
                        setEditing({ mode: 'edit', id: timecode.id });
                      }}
                    >
                      Изменить
                    </Button>
                    <Button size="sm" variant="plain" onClick={() => void remove(timecode.id)}>
                      Удалить
                    </Button>
                  </span>
                ) : null}
              </li>
            ),
          )}
        </ul>
      ) : null}

      {editing.mode === 'add' ? (
        <TimecodeForm
          initial={editing.initial}
          durationSeconds={duration}
          submitLabel="Добавить"
          onSubmit={create}
          onCancel={() => setEditing({ mode: 'none' })}
        />
      ) : timecodes ? (
        <Button size="sm" onClick={openAdd}>
          Добавить таймкод
        </Button>
      ) : null}

      {actionError ? <InlineBanner tone="crit" title={actionError} /> : null}
    </div>
  );
}
