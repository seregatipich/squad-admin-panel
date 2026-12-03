// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UploadClient } from './UploadClient';

interface ProgressTick {
  loaded: number;
  total: number;
}

/** Minimal XMLHttpRequest stand-in: jsdom ships no upload-progress implementation. */
class FakeXhr {
  static last: FakeXhr | null = null;
  static aborted = 0;
  static created = 0;

  upload = { onprogress: null as ((tick: ProgressTick) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  responseText = '';
  method = '';
  url = '';
  body: unknown = null;
  headers: Record<string, string> = {};

  constructor() {
    FakeXhr.last = this;
    FakeXhr.created += 1;
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    if (/[^\x20-\x7e]/.test(value)) throw new TypeError('invalid header value');
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.body = body;
  }

  abort(): void {
    FakeXhr.aborted += 1;
  }
}

function pngFile(size = 2048): File {
  return new File([new Uint8Array(size)], 'clip.png', { type: 'image/png' });
}

function mp4File(): File {
  return new File([new Uint8Array(4096)], 'clip.mp4', { type: 'video/mp4' });
}

function pdfFile(): File {
  return new File([new Uint8Array(16)], 'notes.pdf', { type: 'application/pdf' });
}

function dropFile(file: File): void {
  fireEvent.drop(screen.getByTestId('upload-dropzone'), {
    dataTransfer: { files: [file], types: ['Files'] },
  });
}

beforeEach(() => {
  FakeXhr.last = null;
  FakeXhr.aborted = 0;
  FakeXhr.created = 0;
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  URL.createObjectURL = vi.fn(() => 'blob:preview-1');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UploadClient', () => {
  it('renders the anonymous drop zone with the accepted formats', () => {
    render(<UploadClient token="tok-1" />);
    expect(screen.getByRole('heading', { name: /Загрузка доказательства/ })).toBeInTheDocument();
    expect(screen.getByTestId('upload-dropzone')).toBeInTheDocument();
    expect(screen.getByText(/MP4/)).toBeInTheDocument();
  });

  // WCAG 2.1.1: `display: none` (Tailwind `hidden`) removes the input from the tab
  // order, so keyboard users could never pick a file.
  it('keeps the real file input focusable instead of display:none', async () => {
    render(<UploadClient token="tok-1" />);
    const input = screen.getByTestId('upload-input');
    expect(input).not.toHaveClass('hidden');
    expect(input).toHaveClass('sr-only');

    // Первая остановка — «Подробнее» (ⓘ) у подзаголовка, следующая — поле файла.
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Подробнее' })).toHaveFocus();
    await userEvent.tab();
    expect(input).toHaveFocus();
  });

  it('starts the upload for a file chosen through the keyboard-focused input', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByTestId('upload-input')).toHaveFocus();

    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    expect(FakeXhr.last?.url).toBe('/api/v1/public/media?name=clip.png');
  });

  it('labels the drop zone by the file input so a click anywhere in it opens the picker', () => {
    render(<UploadClient token="tok-1" />);
    expect(screen.getByLabelText(/Перетащите файл/)).toBe(screen.getByTestId('upload-input'));
  });

  it('posts the raw file with the token in X-Upload-Token, not in the URL', async () => {
    render(<UploadClient token="abc.secret" />);
    const file = pngFile();
    await userEvent.upload(screen.getByTestId('upload-input'), file);

    expect(FakeXhr.last?.method).toBe('POST');
    expect(FakeXhr.last?.url).toBe('/api/v1/public/media?name=clip.png');
    expect(FakeXhr.last?.url).not.toContain('abc.secret');
    expect(FakeXhr.last?.headers).toEqual({ 'X-Upload-Token': 'abc.secret' });
    expect(FakeXhr.last?.body).toBe(file);
  });

  it('sends a video as the raw body too, with no timecode step', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), mp4File());
    expect(FakeXhr.last?.url).toBe('/api/v1/public/media?name=clip.mp4');
    expect(FakeXhr.last?.body).toBeInstanceOf(File);
    expect(screen.queryByRole('button', { name: 'Добавить таймкод' })).toBeNull();
  });

  it('refuses a token that cannot be a header value without sending anything', async () => {
    render(<UploadClient token="токен" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    expect(FakeXhr.last?.body).toBeNull();
    expect(await screen.findByRole('alert')).toHaveTextContent('Ссылка');
  });

  it('shows transferred megabytes, speed and percent while uploading', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());

    act(() => {
      FakeXhr.last?.upload.onprogress?.({ loaded: 1024 * 1024, total: 4 * 1024 * 1024 });
    });

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    expect(screen.getByTestId('upload-progress-text')).toHaveTextContent('1.0 МБ');
    expect(screen.getByTestId('upload-progress-text')).toHaveTextContent('4.0 МБ');
  });

  it('reports success once the server answers 201', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());

    act(() => {
      const xhr = FakeXhr.last;
      if (!xhr) throw new Error('no request issued');
      xhr.status = 201;
      xhr.responseText = JSON.stringify({ ok: true, media_id: 'media-1' });
      xhr.onload?.();
    });

    expect(await screen.findByRole('status')).toHaveTextContent('Файл загружен');
  });

  it('explains a spent or expired link when the server answers 403 invalid_upload_token', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());

    act(() => {
      const xhr = FakeXhr.last;
      if (!xhr) throw new Error('no request issued');
      xhr.status = 403;
      xhr.responseText = JSON.stringify({
        code: 'invalid_upload_token',
        message: 'the upload token is unknown, used or expired',
        details: null,
        request_id: null,
      });
      xhr.onload?.();
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Ссылка для загрузки');
    expect(alert).not.toHaveTextContent('unknown, used');
  });

  it('explains a network failure', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());

    act(() => {
      FakeXhr.last?.onerror?.();
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('Сеть');
  });

  it('accepts a dropped file and starts the upload', () => {
    render(<UploadClient token="tok-1" />);
    dropFile(pngFile());
    expect(FakeXhr.last?.url).toBe('/api/v1/public/media?name=clip.png');
  });

  it('refuses an unsupported format locally without issuing a request', () => {
    render(<UploadClient token="tok-1" />);
    dropFile(pdfFile());
    expect(FakeXhr.last).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Принимаются только');
  });

  it('highlights the drop zone while a file is dragged over it', () => {
    render(<UploadClient token="tok-1" />);
    const zone = screen.getByTestId('upload-dropzone');
    fireEvent.dragOver(zone);
    expect(zone).toHaveAttribute('data-dragging', 'true');
    fireEvent.dragLeave(zone);
    expect(zone).toHaveAttribute('data-dragging', 'false');
  });

  it('ignores a drop that carries no file', () => {
    render(<UploadClient token="tok-1" />);
    fireEvent.drop(screen.getByTestId('upload-dropzone'), {
      dataTransfer: { files: [], types: [] },
    });
    expect(FakeXhr.last).toBeNull();
  });

  it('aborts an in-flight upload when unmounted', async () => {
    const view = render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    view.unmount();
    expect(FakeXhr.aborted).toBe(1);
  });

  // The token is single-use, so a second file must never race the first.
  it('ignores a second dropped file while an upload is in flight', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    dropFile(pngFile());
    expect(FakeXhr.created).toBe(1);
  });

  it('locks the input and drop zone once the upload has succeeded', async () => {
    render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    act(() => {
      const xhr = FakeXhr.last;
      if (!xhr) throw new Error('no request issued');
      xhr.status = 201;
      xhr.onload?.();
    });

    expect(screen.getByTestId('upload-input')).toBeDisabled();
    dropFile(pngFile());
    expect(FakeXhr.created).toBe(1);
    expect(screen.getByRole('status')).toHaveTextContent('Файл загружен');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores completion callbacks from a request that is no longer current', async () => {
    const view = render(<UploadClient token="tok-1" />);
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    const first = FakeXhr.last;
    act(() => {
      if (!first) throw new Error('no request issued');
      first.onerror?.();
    });
    await userEvent.upload(screen.getByTestId('upload-input'), pngFile());
    act(() => {
      const second = FakeXhr.last;
      if (!second) throw new Error('no request issued');
      second.status = 201;
      second.onload?.();
    });
    act(() => {
      if (!first) throw new Error('no request issued');
      first.status = 403;
      first.onload?.();
    });

    expect(view.getByRole('status')).toHaveTextContent('Файл загружен');
    expect(view.queryByRole('alert')).toBeNull();
  });
});
