import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { lenientOptional, parseResponseJson } from '@squad/shared-types';
import { z } from 'zod';
import { redactSecrets } from '../redact.js';
import type { MediaPublisher, PublishOutcome } from '../tick.js';

/**
 * Hard ceiling the Telegram Bot API puts on an uploaded file (50 MiB), against
 * the panel's own 2 GiB media cap. There is no chunked path for bots, so a
 * larger file is rejected permanently rather than retried forever — the
 * operator's fallback is YouTube, whose resumable upload has no such limit.
 */
export const TELEGRAM_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Largest image `sendPhoto` accepts (10 MiB); bigger images are sent as documents. */
const TELEGRAM_MAX_PHOTO_BYTES = 10 * 1024 * 1024;

/**
 * Upper bound for one Bot API request. A stalled connection would otherwise
 * hold the whole tick forever. A connection that never opens fails earlier with
 * a connect error and is retried; this timeout only fires once the upload has
 * started, which makes its outcome unknown (see {@link TELEGRAM_DELIVERY_UNKNOWN_ERROR}).
 */
const TELEGRAM_REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Error recorded when the request may have reached Telegram but no response
 * did. Telegram's Bot API has no idempotency key, so sending again could post
 * the media to the channel twice; the publication is failed instead, and an
 * operator who checked the channel deletes it and publishes again.
 */
export const TELEGRAM_DELIVERY_UNKNOWN_ERROR = 'telegram_delivery_unknown';

/**
 * `fetch` failure codes that prove the request body never left this host, so a
 * retry cannot duplicate a post. Any other transport failure (a timeout or a
 * reset mid-upload) leaves the delivery unknown.
 */
const NOT_SENT_ERROR_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** Whether `err` is a `fetch` failure raised before any request bytes were sent. */
function failedBeforeSending(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === 'string' && NOT_SENT_ERROR_CODES.has(cause.code);
}

export interface TelegramPublisherConfig {
  botToken?: string | undefined;
  chatId?: string | undefined;
  mediaBaseDir: string;
  fetch?: typeof fetch | undefined;
  readMedia?: ((absolutePath: string) => Promise<Uint8Array<ArrayBuffer>>) | undefined;
}

/**
 * Builds the public URL of a posted message.
 *
 * Only two chat-id forms are addressable: an `@username` channel and a
 * `-100…` supergroup/channel id. Anything else (a legacy group, a private
 * chat) has no `t.me` link at all, and returning `null` is deliberate — a
 * fabricated URL would be stored as `external_url` and could then be used to
 * justify deleting the local file.
 */
export function telegramMessageUrl(chatId: string, messageId: number): string | null {
  if (chatId.startsWith('@')) {
    const name = chatId.slice(1);
    return name ? `https://t.me/${name}/${messageId}` : null;
  }
  if (chatId.startsWith('-100')) {
    const internal = chatId.slice(4);
    return /^\d+$/.test(internal) ? `https://t.me/c/${internal}/${messageId}` : null;
  }
  return null;
}

/** Fields of a Bot API answer the publisher reads; a malformed one reads as absent. */
const telegramResponseSchema = z.object({
  ok: lenientOptional(z.boolean()),
  description: lenientOptional(z.string()),
  result: lenientOptional(z.object({ message_id: lenientOptional(z.number()) })),
  parameters: lenientOptional(z.object({ retry_after: lenientOptional(z.number()) })),
});

type TelegramResponse = z.infer<typeof telegramResponseSchema>;

/**
 * Creates a Telegram publisher, or `null` when the bot credentials are absent.
 *
 * The `null` return is the configuration gate the whole feature hangs on
 * (mirroring `fetchSteamProfile`'s `if (!deps.apiKey) return null`): the worker
 * defers publications for a destination it cannot reach instead of failing
 * them, so enabling Telegram later drains the backlog rather than finding it
 * dead.
 */
export function createTelegramPublisher(config: TelegramPublisherConfig): MediaPublisher | null {
  const { botToken, chatId } = config;
  if (!botToken || !chatId) return null;

  const doFetch = config.fetch ?? fetch;
  const readMedia = config.readMedia ?? ((absolutePath: string) => readFile(absolutePath));
  const scrub = (message: string): string => redactSecrets(message, [botToken]);

  return async (job): Promise<PublishOutcome> => {
    if (!job.storagePath) return { ok: false, retryable: false, error: 'no_local_file' };
    if (job.sizeBytes > TELEGRAM_MAX_UPLOAD_BYTES) {
      return { ok: false, retryable: false, error: 'telegram_file_too_large' };
    }

    const isVideo = job.mimeType.startsWith('video/');
    const sendAsDocument = !isVideo && job.sizeBytes > TELEGRAM_MAX_PHOTO_BYTES;
    const method = isVideo ? 'sendVideo' : sendAsDocument ? 'sendDocument' : 'sendPhoto';
    const field = isVideo ? 'video' : sendAsDocument ? 'document' : 'photo';
    const absolutePath = path.join(config.mediaBaseDir, job.storagePath);

    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readMedia(absolutePath);
    } catch (err) {
      return {
        ok: false,
        retryable: true,
        error: scrub(`telegram_transport_error: ${(err as Error).message}`),
      };
    }

    let response: Response;
    try {
      const form = new FormData();
      form.set('chat_id', chatId);
      form.set('caption', job.title ?? job.originalFilename);
      form.set(field, new Blob([bytes], { type: job.mimeType }), job.originalFilename);
      response = await doFetch(`https://api.telegram.org/bot${botToken}/${method}`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const safeToRetry = failedBeforeSending(err);
      return {
        ok: false,
        retryable: safeToRetry,
        error: scrub(
          safeToRetry
            ? `telegram_transport_error: ${(err as Error).message}`
            : `${TELEGRAM_DELIVERY_UNKNOWN_ERROR}: ${(err as Error).message}`,
        ),
      };
    }

    let body: TelegramResponse = {};
    try {
      body = await parseResponseJson(telegramResponseSchema, response, 'telegram response');
    } catch {
      // A body that is not a JSON object is only actionable through its status code.
    }

    if (response.status === 429) {
      const retryAfterSeconds = body.parameters?.retry_after;
      return {
        ok: false,
        retryable: true,
        error: 'telegram_rate_limited',
        ...(typeof retryAfterSeconds === 'number'
          ? { retryAfterMs: retryAfterSeconds * 1000 }
          : {}),
      };
    }
    if (response.status >= 500) {
      return { ok: false, retryable: true, error: `telegram_server_error_${response.status}` };
    }
    if (!response.ok || body.ok === false) {
      return {
        ok: false,
        retryable: false,
        error: scrub(`telegram_rejected: ${body.description ?? response.status}`),
      };
    }

    const messageId = body.result?.message_id;
    if (typeof messageId !== 'number') {
      // The upload was accepted; retrying would post it to the channel twice.
      return { ok: false, retryable: false, error: 'telegram_missing_message_id' };
    }

    return {
      ok: true,
      externalId: String(messageId),
      externalUrl: telegramMessageUrl(chatId, messageId),
    };
  };
}
