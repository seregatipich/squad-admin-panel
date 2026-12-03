import { describe, expect, it } from 'vitest';
import type { BanSourceView } from '@/lib/data/external-bans';
import {
  EMPTY_FORM,
  formFromSource,
  requestFromForm,
  requestWithEnabled,
  syncStatusLabel,
} from './helpers';

const SOURCE: BanSourceView = {
  id: 1,
  name: 'SquadBanList',
  format: 'json_generic',
  field_map: { steam_id: 'steamid64' },
  trust: 'trusted',
  reaction: 'kick',
  sync_interval_minutes: 30,
  enabled: true,
  has_auth_header: true,
  last_sync_at: null,
  last_status: null,
  next_sync_at: '2026-12-03T12:00:00Z',
  failures: 0,
  active_bans: 5,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

const valid = { ...EMPTY_FORM, name: ' Список ', url: ' https://x.test/bans.cfg ' };

describe('requestFromForm', () => {
  it('builds the SourceRequest body with trimmed text', () => {
    expect(requestFromForm(valid, 'create')).toEqual({
      ok: true,
      body: {
        name: 'Список',
        url: 'https://x.test/bans.cfg',
        format: 'squad_bans_cfg',
        field_map: null,
        trust: 'normal',
        reaction: 'alert',
        sync_interval_minutes: 60,
        enabled: true,
      },
    });
  });

  it('requires a url only on create and keeps the stored one on edit', () => {
    expect(requestFromForm({ ...valid, url: '' }, 'create')).toMatchObject({ ok: false });
    const edit = requestFromForm({ ...valid, url: '' }, 'edit');
    expect(edit.ok && 'url' in edit.body).toBe(false);
  });

  it('refuses an interval outside 15..10080 and a kick from an untrusted source', () => {
    expect(requestFromForm({ ...valid, interval: '14' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...valid, interval: '10081' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...valid, interval: '1.5' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...valid, reaction: 'kick' }, 'create')).toMatchObject({ ok: false });
    expect(
      requestFromForm({ ...valid, reaction: 'kick', trust: 'trusted' }, 'create'),
    ).toMatchObject({ ok: true });
  });

  it('sends a field_map only for json_generic and csv, and only as an object of strings', () => {
    const csv = { ...valid, format: 'csv' as const };
    expect(requestFromForm({ ...csv, fieldMap: '{"steam_id":"id"}' }, 'create')).toMatchObject({
      ok: true,
      body: { field_map: { steam_id: 'id' } },
    });
    expect(requestFromForm({ ...csv, fieldMap: '[1]' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...csv, fieldMap: '{"a":1}' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...csv, fieldMap: '{oops' }, 'create')).toMatchObject({ ok: false });
    expect(requestFromForm({ ...valid, fieldMap: '{"a":"b"}' }, 'create')).toMatchObject({
      body: { field_map: null },
    });
  });

  it('sends auth_header only when typed, and an empty one to remove it', () => {
    expect(requestFromForm({ ...valid, authHeader: 'Bearer t' }, 'create')).toMatchObject({
      body: { auth_header: 'Bearer t' },
    });
    const cleared = requestFromForm({ ...valid, clearAuth: true, authHeader: 'x' }, 'edit');
    expect(cleared).toMatchObject({ ok: true, body: { auth_header: '' } });
    const kept = requestFromForm(valid, 'edit');
    expect(kept.ok && 'auth_header' in kept.body).toBe(false);
  });
});

describe('source helpers', () => {
  it('fills the edit form without the write-only url and header', () => {
    const form = formFromSource(SOURCE);
    expect(form).toMatchObject({ url: '', authHeader: '', interval: '30', trust: 'trusted' });
    expect(JSON.parse(form.fieldMap)).toEqual({ steam_id: 'steamid64' });
  });

  it('flips enabled and keeps the other stored fields', () => {
    expect(requestWithEnabled(SOURCE, false)).toEqual({
      name: 'SquadBanList',
      format: 'json_generic',
      field_map: { steam_id: 'steamid64' },
      trust: 'trusted',
      reaction: 'kick',
      sync_interval_minutes: 30,
      enabled: false,
    });
  });

  it('words the sync status', () => {
    expect(syncStatusLabel(null)).toBe('ещё не запускалась');
    expect(syncStatusLabel('ok')).toBe('успешно');
    expect(syncStatusLabel('refused_mass_revoke')).toMatch(/отклонена/);
    expect(syncStatusLabel('fetch_failed')).toBe('ошибка: fetch_failed');
  });
});
