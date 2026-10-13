import { describe, expect, it } from 'vitest';
import { createYouTubePublisher } from '../../src/media-publisher/publishers/youtube.js';
import type { MediaPublicationJob, PublishOutcome } from '../../src/media-publisher/tick.js';

/**
 * Recovery paths of the resumable upload and the guarantee that no credential
 * reaches an outcome (and so `media_publications.error`, logs and diag events).
 * `youtube.test.ts` covers the happy path, quota and the three headline
 * recovery cases; this file covers the branches around them.
 */
const CLIENT_ID = '1234-fake.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-fake-client-secret';
const REFRESH_TOKEN = '1//0f-fake-refresh-token';
const FIRST_ACCESS_TOKEN = 'ya29.first-access-token';
const SECOND_ACCESS_TOKEN = 'ya29.second-access-token';
const SESSION_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fake-session';
const NEW_SESSION_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=new-one';
const ALL_SECRETS = [
  CLIENT_ID,
  CLIENT_SECRET,
  REFRESH_TOKEN,
  FIRST_ACCESS_TOKEN,
  SECOND_ACCESS_TOKEN,
];

function makeJob(overrides: Partial<MediaPublicationJob> = {}): MediaPublicationJob {
  return {
    id: '018f0000-0000-7000-8000-000000000001',
    mediaId: '018f0000-0000-7000-8000-0000000000aa',
    destination: 'youtube',
    attempts: 0,
    storagePath: '2026/07/clip.mp4',
    mimeType: 'video/mp4',
    sizeBytes: 10,
    title: 'Clip',
    description: 'Evidence',
    originalFilename: 'clip.mp4',
    interrupted: false,
    uploadSessionUrl: null,
    ...overrides,
  };
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
}

type Responder = (call: Call, index: number) => Response | Promise<Response>;

/** Records every request and answers each from `responder`; the token endpoint hands out tokens in order. */
function scripted(
  responder: Responder,
  tokens: string[] = [FIRST_ACCESS_TOKEN, SECOND_ACCESS_TOKEN],
) {
  const calls: Call[] = [];
  let tokenIndex = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(
        Object.entries((init?.headers as Record<string, string> | undefined) ?? {}).map(
          ([name, value]) => [name.toLowerCase(), value],
        ),
      ),
    };
    calls.push(call);
    if (call.url.startsWith('https://oauth2.googleapis.com/token')) {
      const token = tokens[Math.min(tokenIndex, tokens.length - 1)];
      tokenIndex += 1;
      return new Response(JSON.stringify({ access_token: token }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return responder(call, calls.length - 1);
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function publisherFor(fetchImpl: typeof fetch, readStarts: number[] = []) {
  const publisher = createYouTubePublisher({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    refreshToken: REFRESH_TOKEN,
    mediaBaseDir: '/srv/media',
    fetch: fetchImpl,
    readMedia: async (_path, opts) => {
      readStarts.push(opts?.start ?? 0);
      return new Uint8Array(10 - (opts?.start ?? 0));
    },
    now: () => new Date('2026-07-14T12:00:00Z'),
  });
  if (!publisher) throw new Error('expected a configured youtube publisher');
  return publisher;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function expectNoSecrets(outcome: PublishOutcome): void {
  const serialized = JSON.stringify(outcome);
  for (const secret of ALL_SECRETS) expect(serialized).not.toContain(secret);
}

describe('youtube resumable upload — recovery across attempts', () => {
  it('finishes a half-sent upload on the next attempt: refreshes the token, asks for the offset, sends the rest', async () => {
    let attempt = 1;
    const starts: number[] = [];
    const { fetch: fetchImpl, calls } = scripted((call) => {
      if (
        call.url ===
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus'
      ) {
        return new Response(null, { status: 200, headers: { location: SESSION_URL } });
      }
      if (attempt === 1) return new Response(null, { status: 503 });
      if (call.headers['content-length'] === '0') {
        return new Response(null, { status: 308, headers: { range: 'bytes=0-5' } });
      }
      return json(200, { id: 'yt-done' });
    });
    const publisher = publisherFor(fetchImpl, starts);

    const first = await publisher(makeJob());
    expect(first).toMatchObject({ ok: false, retryable: true, uploadSessionUrl: SESSION_URL });

    attempt = 2;
    const second = await publisher(
      makeJob({
        attempts: 1,
        uploadSessionUrl: (first as { uploadSessionUrl: string }).uploadSessionUrl,
      }),
    );

    expect(second).toEqual({
      ok: true,
      externalId: 'yt-done',
      externalUrl: 'https://www.youtube.com/watch?v=yt-done',
    });
    expect(starts).toEqual([0, 6]);
    const tokenCalls = calls.filter((call) =>
      call.url.startsWith('https://oauth2.googleapis.com/token'),
    );
    expect(tokenCalls).toHaveLength(2);
    const statusCheck = calls.find((call) => call.headers['content-length'] === '0');
    expect(statusCheck?.headers.authorization).toBe(`Bearer ${SECOND_ACCESS_TOKEN}`);
    const resumedUpload = calls.at(-1);
    expect(resumedUpload?.headers['content-range']).toBe('bytes 6-9/10');
    expect(resumedUpload?.headers['content-length']).toBe('4');
  });

  it('never sends the access token to the upload session URL', async () => {
    const { fetch: fetchImpl, calls } = scripted((call) =>
      call.url === SESSION_URL
        ? json(200, { id: 'yt-1' })
        : new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );

    await publisherFor(fetchImpl)(makeJob());

    const upload = calls.find((call) => call.method === 'PUT');
    expect(upload?.url).toBe(SESSION_URL);
    expect(JSON.stringify(upload?.headers)).not.toContain(FIRST_ACCESS_TOKEN);
    expect(upload?.headers.authorization).toBeUndefined();
  });

  it('resumes from zero on the same session when Google reports 308 without a Range', async () => {
    const starts: number[] = [];
    const { fetch: fetchImpl, calls } = scripted((call) =>
      call.headers['content-length'] === '0'
        ? new Response(null, { status: 308 })
        : json(200, { id: 'yt-from-zero' }),
    );

    const outcome = await publisherFor(
      fetchImpl,
      starts,
    )(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toMatchObject({ ok: true, externalId: 'yt-from-zero' });
    expect(starts).toEqual([0]);
    expect(calls.at(-1)).toMatchObject({ url: SESSION_URL });
    expect(calls.at(-1)?.headers['content-range']).toBe('bytes 0-9/10');
  });

  it('treats an unreadable Range header as nothing uploaded', async () => {
    const starts: number[] = [];
    const { fetch: fetchImpl } = scripted((call) =>
      call.headers['content-length'] === '0'
        ? new Response(null, { status: 308, headers: { range: 'bytes=garbage' } })
        : json(200, { id: 'yt-1' }),
    );

    await publisherFor(fetchImpl, starts)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(starts).toEqual([0]);
  });

  it('opens a new session when the status check answers 200 without a video id', async () => {
    const { fetch: fetchImpl, calls } = scripted((call) => {
      if (call.url === SESSION_URL) return json(200, {});
      if (call.url === NEW_SESSION_URL) return json(200, { id: 'yt-new' });
      return new Response(null, { status: 200, headers: { location: NEW_SESSION_URL } });
    });

    const outcome = await publisherFor(fetchImpl)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toMatchObject({ ok: true, externalId: 'yt-new' });
    expect(calls.map((call) => call.url).filter((url) => url.includes('upload_id'))).toEqual([
      SESSION_URL,
      NEW_SESSION_URL,
    ]);
  });

  it('keeps the session for a retry when its status check hits a server error', async () => {
    const { fetch: fetchImpl, calls } = scripted(() => new Response(null, { status: 502 }));

    const outcome = await publisherFor(fetchImpl)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toEqual({
      ok: false,
      retryable: true,
      error: 'youtube_session_status_server_error_502',
    });
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('defers to the quota reset on a quota error from the status check and keeps the session', async () => {
    const { fetch: fetchImpl } = scripted(() =>
      json(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toMatchObject({
      ok: false,
      retryable: true,
      quota: true,
      error: 'quota_exceeded',
      uploadSessionUrl: SESSION_URL,
    });
  });

  it('keeps the session when the status check fails in transport', async () => {
    const { fetch: fetchImpl } = scripted(() => {
      throw new Error('socket hang up');
    });

    const outcome = await publisherFor(fetchImpl)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toMatchObject({
      ok: false,
      retryable: true,
      uploadSessionUrl: SESSION_URL,
      error: expect.stringContaining('socket hang up'),
    });
  });

  it('fails permanently when the status check is rejected as a client error, without a session to keep', async () => {
    const { fetch: fetchImpl } = scripted(() =>
      json(401, { error: { message: 'Invalid Credentials' } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob({ uploadSessionUrl: SESSION_URL }));

    expect(outcome).toMatchObject({
      ok: false,
      retryable: false,
      error: 'youtube_session_status_rejected_401: Invalid Credentials',
    });
    expect(outcome).not.toHaveProperty('uploadSessionUrl');
  });

  it('keeps the new session when the upload response carries no video id', async () => {
    const { fetch: fetchImpl } = scripted((call) =>
      call.url === SESSION_URL
        ? json(200, {})
        : new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob());

    expect(outcome).toEqual({
      ok: false,
      retryable: true,
      error: 'youtube_missing_video_id',
      uploadSessionUrl: SESSION_URL,
    });
  });

  it('keeps the session when the byte upload dies mid-transfer', async () => {
    const { fetch: fetchImpl } = scripted((call) => {
      if (call.url === SESSION_URL) throw new Error('read ECONNRESET');
      return new Response(null, { status: 200, headers: { location: SESSION_URL } });
    });

    const outcome = await publisherFor(fetchImpl)(makeJob());

    expect(outcome).toMatchObject({
      ok: false,
      retryable: true,
      uploadSessionUrl: SESSION_URL,
      error: expect.stringContaining('ECONNRESET'),
    });
  });

  it('keeps a quota wall hit mid-upload together with its session', async () => {
    const { fetch: fetchImpl } = scripted((call) =>
      call.url === SESSION_URL
        ? json(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } })
        : new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob());

    expect(outcome).toMatchObject({ quota: true, retryable: true, uploadSessionUrl: SESSION_URL });
  });

  it('does not attach a session to a permanent upload rejection', async () => {
    const { fetch: fetchImpl } = scripted((call) =>
      call.url === SESSION_URL
        ? json(400, { error: { message: 'Bad video' } })
        : new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob());

    expect(outcome).toMatchObject({ ok: false, retryable: false });
    expect(outcome).not.toHaveProperty('uploadSessionUrl');
  });
});

describe('youtube token refresh', () => {
  it('retries later when the token endpoint throttles with 429', async () => {
    const fetchImpl = (async () => new Response(null, { status: 429 })) as unknown as typeof fetch;

    expect(await publisherFor(fetchImpl)(makeJob())).toEqual({
      ok: false,
      retryable: true,
      error: 'youtube_token_server_error_429',
    });
  });

  it('refreshes the access token on every attempt instead of reusing an old one', async () => {
    const { fetch: fetchImpl, calls } = scripted(
      () => new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );
    const publisher = publisherFor(fetchImpl);

    await publisher(makeJob());
    await publisher(makeJob());

    const initiates = calls.filter((call) => call.url.includes('uploadType=resumable'));
    expect(initiates.map((call) => call.headers.authorization)).toEqual([
      `Bearer ${FIRST_ACCESS_TOKEN}`,
      `Bearer ${SECOND_ACCESS_TOKEN}`,
    ]);
  });

  it('sends the refresh token only to the token endpoint', async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      bodies.push(`${url} ${String(init?.body ?? '')} ${JSON.stringify(init?.headers ?? {})}`);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        return json(200, { access_token: FIRST_ACCESS_TOKEN });
      }
      if (url === SESSION_URL) return json(200, { id: 'yt-1' });
      return new Response(null, { status: 200, headers: { location: SESSION_URL } });
    }) as unknown as typeof fetch;

    await publisherFor(fetchImpl)(makeJob());

    const leaking = bodies.filter(
      (entry) =>
        !entry.startsWith('https://oauth2.googleapis.com/token') && entry.includes(REFRESH_TOKEN),
    );
    expect(leaking).toEqual([]);
    expect(bodies[0]).toContain(`refresh_token=${encodeURIComponent(REFRESH_TOKEN)}`);
  });
});

describe('youtube secret scrubbing in every leg', () => {
  const echoing = (secretsToEcho: string) => new Error(`request failed: ${secretsToEcho}`);

  it.each([
    ['token request', 'token'],
    ['session status check', 'status'],
    ['session initiation', 'initiate'],
    ['byte upload', 'upload'],
  ])('redacts every credential from a transport error in the %s', async (_label, leg) => {
    // No access token exists yet while the token request itself fails.
    const echoed = [
      CLIENT_ID,
      CLIENT_SECRET,
      REFRESH_TOKEN,
      ...(leg === 'token' ? [] : [FIRST_ACCESS_TOKEN]),
    ].join(' ');
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const isToken = url.startsWith('https://oauth2.googleapis.com/token');
      const isStatus =
        url === SESSION_URL &&
        init?.headers &&
        (init.headers as Record<string, string>)['content-length'] === '0';
      const isInitiate = url.includes('uploadType=resumable');
      const isUpload = url === SESSION_URL && !isStatus;
      if (isToken) {
        if (leg === 'token') throw echoing(echoed);
        return json(200, { access_token: FIRST_ACCESS_TOKEN });
      }
      if (isStatus) {
        if (leg === 'status') throw echoing(echoed);
        return new Response(null, { status: 404 });
      }
      if (isInitiate) {
        if (leg === 'initiate') throw echoing(echoed);
        return new Response(null, { status: 200, headers: { location: SESSION_URL } });
      }
      if (isUpload) throw echoing(echoed);
      return new Response(null, { status: 500 });
    }) as unknown as typeof fetch;
    const job = leg === 'status' ? makeJob({ uploadSessionUrl: SESSION_URL }) : makeJob();

    const outcome = await publisherFor(fetchImpl)(job);

    expect(outcome).toMatchObject({ ok: false, retryable: true });
    expect((outcome as { error: string }).error).toContain('[redacted]');
    expectNoSecrets(outcome);
  });

  it.each([
    ['session initiation', 'initiate'],
    ['session status check', 'status'],
    ['byte upload', 'upload'],
  ])('redacts credentials Google echoes back in a rejection from the %s', async (_label, leg) => {
    const echoedMessage = `rejected ${FIRST_ACCESS_TOKEN} for ${REFRESH_TOKEN} (${CLIENT_SECRET})`;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://oauth2.googleapis.com/token')) {
        return json(200, { access_token: FIRST_ACCESS_TOKEN });
      }
      const isStatus =
        url === SESSION_URL &&
        (init?.headers as Record<string, string> | undefined)?.['content-length'] === '0';
      if (isStatus) {
        return leg === 'status'
          ? json(400, { error: { message: echoedMessage } })
          : new Response(null, { status: 308, headers: { range: 'bytes=0-1' } });
      }
      if (url.includes('uploadType=resumable')) {
        return leg === 'initiate'
          ? json(400, { error: { message: echoedMessage } })
          : new Response(null, { status: 200, headers: { location: SESSION_URL } });
      }
      return json(400, { error: { message: echoedMessage } });
    }) as unknown as typeof fetch;
    const job = leg === 'status' ? makeJob({ uploadSessionUrl: SESSION_URL }) : makeJob();

    const outcome = await publisherFor(fetchImpl)(job);

    expect(outcome).toMatchObject({ ok: false, retryable: false });
    expect((outcome as { error: string }).error).toContain(
      'rejected [redacted] for [redacted] ([redacted])',
    );
    expectNoSecrets(outcome);
  });

  it('does not surface the access token on a quota outcome', async () => {
    const { fetch: fetchImpl } = scripted((call) =>
      call.url === SESSION_URL
        ? json(403, {
            error: { message: FIRST_ACCESS_TOKEN, errors: [{ reason: 'quotaExceeded' }] },
          })
        : new Response(null, { status: 200, headers: { location: SESSION_URL } }),
    );

    const outcome = await publisherFor(fetchImpl)(makeJob());

    expect(outcome).toMatchObject({ quota: true });
    expectNoSecrets(outcome);
  });
});
