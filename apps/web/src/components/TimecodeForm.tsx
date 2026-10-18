'use client';

import { useId, useState } from 'react';
import { Button, TextInput } from '@/components/ui';
import {
  formatTimecode,
  MEDIA_TIMECODE_NOTE_MAX_LENGTH,
  type TimecodeDraft,
  validateTimecodeDraft,
} from '@/lib/timecodes';

/**
 * Inline add/edit form of one video timecode: the time (seconds, `m:ss` or
 * `h:mm:ss`) and a short note, checked by {@link validateTimecodeDraft} before
 * `onSubmit` runs. Shared by the panel's video player and the public upload page.
 *
 * @param initial Prefilled values: the current playback position when adding, the stored timecode when editing.
 * @param durationSeconds The video's duration, for the "past the end" check; `NaN` while unknown.
 * @param submitLabel Caption of the submit button.
 * @param onSubmit Receives the checked draft; a rejected promise keeps the form open (the caller shows the error).
 * @param onCancel Closes the form without saving.
 */
export function TimecodeForm({
  initial,
  durationSeconds,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: TimecodeDraft;
  durationSeconds: number;
  submitLabel: string;
  onSubmit: (draft: TimecodeDraft) => Promise<void> | void;
  onCancel: () => void;
}) {
  const [offsetText, setOffsetText] = useState(() => formatTimecode(initial.offset_seconds));
  const [noteText, setNoteText] = useState(initial.note);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const errorId = useId();

  const submit = async () => {
    const check = validateTimecodeDraft(offsetText, noteText, durationSeconds);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSubmit(check.draft);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="mt-2 space-y-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <TextInput
          size="sm"
          aria-label="Время"
          value={offsetText}
          onChange={(event) => setOffsetText(event.target.value)}
          invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          className="w-24 font-mono"
          inputMode="decimal"
        />
        <TextInput
          size="sm"
          aria-label="Описание"
          placeholder="Что происходит"
          value={noteText}
          maxLength={MEDIA_TIMECODE_NOTE_MAX_LENGTH}
          onChange={(event) => setNoteText(event.target.value)}
          className="min-w-40 flex-1"
        />
        <Button size="sm" variant="primary" type="submit" loading={saving}>
          {submitLabel}
        </Button>
        <Button size="sm" type="button" onClick={onCancel}>
          Отмена
        </Button>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-crit">
          {error}
        </p>
      ) : null}
    </form>
  );
}
