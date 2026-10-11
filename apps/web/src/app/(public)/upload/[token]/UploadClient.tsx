'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { InlineBanner, PageContainer, PageHeader } from '@/components/ui';
import {
  ACCEPTED_UPLOAD_TYPES,
  computeProgress,
  isAcceptedUploadType,
  type UploadProgress,
  uploadErrorMessage,
} from './upload-progress';

type Phase = 'idle' | 'uploading' | 'done' | 'error';

const IDLE_PROGRESS: UploadProgress = {
  percent: 0,
  loaded: '0.0 МБ',
  total: '0.0 МБ',
  speed: '—',
};

/**
 * Вся зона загрузки — это `<label>` вокруг настоящего `<input type="file">`, а
 * не кнопка: диалог файлов открывает сам браузер, и подменить его кнопкой значит
 * потерять клавиатурный путь. Сам input скрыт только визуально (`sr-only`), а не
 * `display: none`: иначе он не получает фокус, и кольцо фокуса рисует метка
 * через `has-[:focus-visible]`. Размеры «кнопки» (§6) выписаны вручную —
 * примитив `Button` рендерит `<button>` и сюда не подходит.
 */
const FILE_BUTTON_CLASS =
  'mt-4 inline-flex h-8 items-center justify-center rounded-ctl bg-accent px-3 text-xs font-medium text-bg transition-colors duration-150 group-hover:brightness-110';

/**
 * Public, session-less upload page for a one-time link (VIDEO-3, #159). The
 * token in the URL is the only credential: the page never reads a cookie,
 * never calls a panel endpoint besides `POST /api/v1/public/media`, and shows
 * the uploader nothing about the panel beyond success or failure.
 *
 * Uses `XMLHttpRequest` rather than `fetch` purely because it is the only
 * browser API that reports upload progress, which the transferred-megabytes
 * and speed readout needs.
 */
export function UploadClient({ token }: { token: string }) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState<UploadProgress>(IDLE_PROGRESS);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [filename, setFilename] = useState<string | null>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  // Mirrors `phase` synchronously: two files dropped in the same tick would
  // both see the stale render-time `phase`, and the one-time token lets only
  // one request win, so the guard must not wait for a re-render.
  const phaseRef = useRef<Phase>('idle');

  const changePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  useEffect(() => {
    return () => {
      xhrRef.current?.abort();
      xhrRef.current = null;
    };
  }, []);

  const startUpload = useCallback(
    (file: File) => {
      // The link is single-use: while one upload is in flight, or after one
      // succeeded, a new file could only burn a request and end in a 410.
      if (phaseRef.current === 'uploading' || phaseRef.current === 'done') return;
      if (!isAcceptedUploadType(file.type)) {
        changePhase('error');
        setError(uploadErrorMessage(415));
        return;
      }

      setFilename(file.name);
      changePhase('uploading');
      setError(null);
      setProgress(IDLE_PROGRESS);

      const startedAt = Date.now();
      const body = new FormData();
      body.append('file', file);

      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.upload.onprogress = (tick: { loaded: number; total: number }) => {
        setProgress(computeProgress(tick.loaded, tick.total, Date.now() - startedAt));
      };
      // A request that is no longer current (superseded or aborted) must not
      // overwrite the outcome of the one that is.
      xhr.onload = () => {
        if (xhrRef.current !== xhr) return;
        xhrRef.current = null;
        if (xhr.status === 201) {
          changePhase('done');
          return;
        }
        changePhase('error');
        setError(uploadErrorMessage(xhr.status));
      };
      xhr.onerror = () => {
        if (xhrRef.current !== xhr) return;
        xhrRef.current = null;
        changePhase('error');
        setError('Сеть недоступна — загрузка не завершилась. Попробуйте ещё раз.');
      };
      xhr.open('POST', `/api/v1/public/media?token=${encodeURIComponent(token)}`);
      xhr.send(body);
    },
    [token, changePhase],
  );

  const onDrop = useCallback(
    (event: React.DragEvent<HTMLLabelElement>) => {
      event.preventDefault();
      setDragging(false);
      const file = event.dataTransfer?.files?.[0];
      if (file) startUpload(file);
    },
    [startUpload],
  );

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Загрузка доказательства"
        subtitle="Эта ссылка одноразовая и действует ограниченное время. Вход в панель не требуется."
      />

      {/* The whole zone is the label of the real file input: clicking it or
          pressing Space on the focused (visually hidden) input opens the picker,
          and drag-and-drop is a pointer-only extra on top of that. */}
      <label
        data-testid="upload-dropzone"
        data-dragging={dragging ? 'true' : 'false'}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`group block cursor-pointer rounded-card border border-dashed p-8 text-center transition-colors duration-150 has-[:focus-visible]:outline has-[:focus-visible]:outline-1 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${
          dragging ? 'border-accent bg-accent-dim' : 'border-line bg-surface'
        }`}
      >
        <span className="block text-[13px] text-ink">
          Перетащите файл сюда или выберите его вручную.
        </span>
        <span className="mt-1 block text-xs text-ink-3">Поддерживаются MP4, WebM, PNG и JPEG.</span>
        <span className={FILE_BUTTON_CLASS}>Выбрать файл</span>
        <input
          data-testid="upload-input"
          type="file"
          className="sr-only"
          accept={ACCEPTED_UPLOAD_TYPES.join(',')}
          disabled={phase === 'uploading' || phase === 'done'}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) startUpload(file);
          }}
        />
      </label>

      {phase === 'uploading' && (
        <div className="space-y-2">
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            aria-label="Прогресс загрузки"
            className="h-1 w-full overflow-hidden rounded-xs bg-raised"
          >
            <div
              className="h-full rounded-xs bg-accent transition-[width] duration-150"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <p data-testid="upload-progress-text" className="text-xs text-ink-3">
            {filename ? `${filename} — ` : ''}
            {progress.loaded} из {progress.total} ({progress.percent}%), {progress.speed}
          </p>
        </div>
      )}

      {phase === 'done' && (
        <InlineBanner
          tone="good"
          title="Файл загружен."
          description="Спасибо — администратор увидит его в деле."
        />
      )}

      {phase === 'error' && error && <InlineBanner tone="crit" title={error} />}
    </PageContainer>
  );
}
