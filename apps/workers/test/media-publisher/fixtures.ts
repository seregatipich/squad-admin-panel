import type { MediaPublicationJob } from '../../src/media-publisher/tick.js';

/** A claimed Telegram publication of a 1 KiB clip; a test overrides what it exercises. */
export function makeJob(overrides: Partial<MediaPublicationJob> = {}): MediaPublicationJob {
  return {
    id: '018f0000-0000-7000-8000-000000000001',
    mediaId: '018f0000-0000-7000-8000-0000000000aa',
    destination: 'telegram',
    attempts: 0,
    storagePath: '2026/07/clip.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 1024,
    title: 'Нарушение на Yehorivka',
    description: null,
    originalFilename: 'clip.mp4',
    interrupted: false,
    uploadSessionUrl: null,
    ...overrides,
  };
}

/** A JSON `Response` as the Telegram and Google APIs answer. */
export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
