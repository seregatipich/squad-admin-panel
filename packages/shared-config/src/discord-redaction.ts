import { Writable } from 'node:stream';

const WEBHOOK_TOKEN_PATTERN =
  /(https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/)[A-Za-z0-9_.-]+/gi;

/**
 * The password of a `scheme://user:password@host` connection string, as it
 * appears in a driver error message (`postgres://app:PW@db:5432/app`,
 * `redis://:PW@cache`). The user (possibly empty) and the scheme are kept; an
 * unescaped `@` inside the password is covered by matching up to the last one.
 * Quotes and backslashes end a match so the text stays valid inside a JSON
 * log line.
 */
const URL_CREDENTIALS_PATTERN = /([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'\\]*:)[^\s/"'\\]+(?=@)/gi;

const REDACTED_TOKEN = '****';
const REDACTED_CREDENTIAL = '[redacted]';

export function redactDiscordSecrets(input: string): string {
  return input.replace(WEBHOOK_TOKEN_PATTERN, `$1${REDACTED_TOKEN}`);
}

/**
 * Masks the password of every `scheme://user:password@host` URL in `input`, so
 * a database or Redis error message that quotes its connection string cannot
 * carry the credential into a log line.
 *
 * @param input - Text that may contain connection strings.
 * @returns `input` with each URL password replaced by `[redacted]`.
 */
export function redactUrlCredentials(input: string): string {
  return input.replace(URL_CREDENTIALS_PATTERN, `$1${REDACTED_CREDENTIAL}`);
}

export function containsDiscordWebhookUrl(input: string): boolean {
  WEBHOOK_TOKEN_PATTERN.lastIndex = 0;
  return WEBHOOK_TOKEN_PATTERN.test(input);
}

interface WritableLike {
  write(chunk: string): unknown;
}

export function createDiscordRedactingStream(inner: WritableLike): Writable {
  return new Writable({
    write(chunk, _encoding, callback) {
      try {
        inner.write(redactUrlCredentials(redactDiscordSecrets(String(chunk))));
        callback();
      } catch (err) {
        callback(err as Error);
      }
    },
  });
}
