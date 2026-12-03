import { describe, expect, it } from 'vitest';
import type { ServerView } from '@/lib/data/server-admin';
import { formFromServer, lifecycleAvailability, patchFromForm, validateLicense } from './helpers';

const SERVER = {
  name: 'Alpha',
  allowed_cpus: null,
  memory_max_mb: 8192,
  seed_live_at: 40,
  seed_hysteresis: 5,
} as ServerView;

describe('patchFromForm', () => {
  it('sends nothing for an untouched form', () => {
    expect(patchFromForm(formFromServer(SERVER), SERVER)).toEqual({ ok: true, body: {} });
  });

  it('sends only the changed fields and null to clear the CPU list', () => {
    const form = {
      ...formFromServer(SERVER),
      name: ' Beta ',
      allowedCpus: '0-3,8',
      seedLiveAt: '50',
    };
    expect(patchFromForm(form, SERVER)).toEqual({
      ok: true,
      body: { name: 'Beta', allowed_cpus: '0-3,8', seed_live_at: 50 },
    });
    const withCpus = { ...SERVER, allowed_cpus: '0-3' } as ServerView;
    expect(patchFromForm({ ...formFromServer(withCpus), allowedCpus: '' }, withCpus)).toEqual({
      ok: true,
      body: { allowed_cpus: null },
    });
  });

  it('refuses what the backend refuses', () => {
    const form = formFromServer(SERVER);
    for (const bad of [
      { name: '' },
      { name: 'x'.repeat(65) },
      { allowedCpus: 'a-b' },
      { memoryMaxMb: '255' },
      { memoryMaxMb: '1048577' },
      { memoryMaxMb: '' },
      { seedLiveAt: '0' },
      { seedHysteresis: '-1' },
      { seedHysteresis: '40' },
    ]) {
      expect(patchFromForm({ ...form, ...bad }, SERVER)).toMatchObject({ ok: false });
    }
  });
});

describe('validateLicense', () => {
  it('needs non-empty text of at most 64 KiB without NUL', () => {
    expect(validateLicense('text')).toBeNull();
    expect(validateLicense('   ')).not.toBeNull();
    expect(validateLicense('a'.repeat(64 * 1024 + 1))).not.toBeNull();
    expect(validateLicense('a\0b')).not.toBeNull();
  });
});

describe('lifecycleAvailability', () => {
  it('offers start and reinstall when idle, stop and restart when running', () => {
    expect(lifecycleAvailability('stopped')).toMatchObject({
      start: true,
      reinstall: true,
      stop: false,
    });
    expect(lifecycleAvailability('running')).toMatchObject({
      stop: true,
      restart: true,
      start: false,
    });
    expect(lifecycleAvailability('creating')).toMatchObject({
      start: false,
      stop: false,
      forceStop: false,
    });
  });
});
