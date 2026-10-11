import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  containsDiscordWebhookUrl,
  createDiscordRedactingStream,
  redactDiscordSecrets,
  redactUrlCredentials,
} from '../src/discord-redaction.js';

const WEBHOOK_TOKEN = 'aB3d_Ef-9Zk0LmNoPqRsTuVwXyZ1234567890abcdefGHIJKLMNOPqrstuvwx';
const WEBHOOK_URL = `https://discord.com/api/webhooks/123456789012345678/${WEBHOOK_TOKEN}`;

describe('redactDiscordSecrets', () => {
  it('replaces the token segment with a mask while keeping the id', () => {
    const out = redactDiscordSecrets(`sending to ${WEBHOOK_URL} now`);
    expect(out).toContain('https://discord.com/api/webhooks/123456789012345678/****');
    expect(out).not.toContain(WEBHOOK_TOKEN);
    expect(out).not.toContain(WEBHOOK_URL);
  });

  it('redacts versioned api paths and discordapp.com host', () => {
    const versioned = `https://discordapp.com/api/v10/webhooks/987654321098765432/${WEBHOOK_TOKEN}`;
    const out = redactDiscordSecrets(versioned);
    expect(out).not.toContain(WEBHOOK_TOKEN);
    expect(out).toContain('webhooks/987654321098765432/****');
  });

  it('redacts multiple occurrences in one string', () => {
    const out = redactDiscordSecrets(`${WEBHOOK_URL} and ${WEBHOOK_URL}`);
    expect(out).not.toContain(WEBHOOK_TOKEN);
    expect(out.match(/\*\*\*\*/g)?.length).toBe(2);
  });

  it('leaves unrelated strings untouched', () => {
    expect(redactDiscordSecrets('nothing secret here')).toBe('nothing secret here');
  });

  it('containsDiscordWebhookUrl detects the pattern', () => {
    expect(containsDiscordWebhookUrl(WEBHOOK_URL)).toBe(true);
    expect(containsDiscordWebhookUrl('https://example.com/foo')).toBe(false);
  });
});

describe('redactUrlCredentials', () => {
  it('masks the password of a connection string and keeps the rest', () => {
    expect(redactUrlCredentials('connect ECONNREFUSED postgres://app:S3cr3t@db:5432/app')).toBe(
      'connect ECONNREFUSED postgres://app:[redacted]@db:5432/app',
    );
  });

  it('masks a password after an empty user and an unescaped @ inside it', () => {
    expect(redactUrlCredentials('redis://:pw@cache:6379')).toBe('redis://:[redacted]@cache:6379');
    expect(redactUrlCredentials('postgres://u:p@ss@host/db')).toBe(
      'postgres://u:[redacted]@host/db',
    );
  });

  it('masks every URL in the text', () => {
    const out = redactUrlCredentials('a amqp://u:one@h1 b https://u:two@h2/x');
    expect(out).not.toMatch(/one|two/);
    expect(out.match(/\[redacted\]/g)?.length).toBe(2);
  });

  it('leaves URLs without credentials and ordinary text alone', () => {
    for (const text of [
      'https://example.com:8443/path@frag',
      'http://host:8080',
      'mail me@example.com about host:port',
      'nothing secret here',
    ]) {
      expect(redactUrlCredentials(text)).toBe(text);
    }
  });

  it('does not run past a JSON string boundary', () => {
    const line = JSON.stringify({ msg: 'postgres://u:pw@h/db', next: 'still here' });
    expect(JSON.parse(redactUrlCredentials(line))).toEqual({
      msg: 'postgres://u:[redacted]@h/db',
      next: 'still here',
    });
  });
});

describe('createDiscordRedactingStream', () => {
  function capture(): { stream: Writable; read: () => string } {
    let buffer = '';
    const inner = new Writable({
      write(chunk, _enc, cb) {
        buffer += String(chunk);
        cb();
      },
    });
    return { stream: createDiscordRedactingStream(inner), read: () => buffer };
  }

  it('scrubs a serialized log line containing a webhook url in a message', () => {
    const sink = capture();
    sink.stream.write(`${JSON.stringify({ level: 30, msg: `send ${WEBHOOK_URL}` })}\n`);
    expect(sink.read()).not.toContain(WEBHOOK_TOKEN);
    expect(sink.read()).toContain('****');
  });

  it('scrubs the url embedded in a serialized error stack', () => {
    const sink = capture();
    const errLine = JSON.stringify({
      level: 50,
      err: { message: `fetch failed ${WEBHOOK_URL}`, stack: `Error: boom ${WEBHOOK_URL}` },
      msg: 'discord send failed',
    });
    sink.stream.write(`${errLine}\n`);
    const out = sink.read();
    expect(out).not.toContain(WEBHOOK_TOKEN);
    expect(out).not.toContain(WEBHOOK_URL);
  });

  it('scrubs a connection-string password quoted in an error message', () => {
    const sink = capture();
    sink.stream.write(
      `${JSON.stringify({ level: 50, err: { message: 'connect ECONNREFUSED postgres://app:S3cr3t@db:5432/app' } })}\n`,
    );
    expect(sink.read()).not.toContain('S3cr3t');
    expect(sink.read()).toContain('postgres://app:[redacted]@db:5432/app');
  });

  it('forwards unrelated lines unchanged', () => {
    const sink = capture();
    sink.stream.write('{"level":30,"msg":"nothing to hide"}\n');
    expect(sink.read()).toBe('{"level":30,"msg":"nothing to hide"}\n');
  });

  it('propagates an inner write error to the stream callback', async () => {
    const stream = createDiscordRedactingStream({
      write() {
        throw new Error('inner boom');
      },
    });
    stream.on('error', () => {});
    const err = await new Promise<Error | null | undefined>((resolve) => {
      stream.write('x', (e) => resolve(e));
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('inner boom');
  });
});
