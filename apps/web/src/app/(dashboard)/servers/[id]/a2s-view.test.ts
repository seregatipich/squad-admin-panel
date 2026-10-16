import { describe, expect, it } from 'vitest';
import { formatDateTimeRu } from '@/lib/format';
import { a2sView, currentMapName } from './a2s-view';

const AT = '2026-10-02T10:05:00.000Z';

describe('a2sView (#127)', () => {
  it('shows nothing before the first check', () => {
    expect(a2sView(null)).toBeNull();
    expect(a2sView(undefined)).toBeNull();
  });

  it('shows an answering server as good', () => {
    expect(a2sView({ visible: true, queried_at: AT, last_success_at: AT })).toEqual({
      state: 'good',
      label: 'отвечает',
      detail: null,
    });
  });

  it('shows no answer as a warning with the time of the last answer, not as hidden or critical', () => {
    const view = a2sView({ visible: null, reason: 'timeout', last_success_at: AT });
    expect(view).toEqual({
      state: 'warn',
      label: 'запрос не отвечает',
      detail: `последний ответ: ${formatDateTimeRu(AT)}`,
    });
  });

  it('says there was never an answer when there is no last success', () => {
    expect(a2sView({ visible: null, reason: 'timeout', last_success_at: null })?.detail).toBe(
      'ответов не было',
    );
    expect(a2sView({ visible: null, reason: 'refused_address' })?.detail).toBe('ответов не было');
  });

  it('treats the old worker timeout entry (visible:false, reason timeout) as no answer', () => {
    expect(a2sView({ visible: false, reason: 'timeout' })).toMatchObject({
      state: 'warn',
      label: 'запрос не отвечает',
    });
  });

  it('shows a server that answered and reports itself not visible as hidden', () => {
    expect(a2sView({ visible: false, last_success_at: AT })).toEqual({
      state: 'warn',
      label: 'скрыт в списке серверов',
      detail: null,
    });
  });

  describe('with the listing flags RCON reports (Squad 10.x lists through EOS)', () => {
    it('reads a licensed server as listed even though the query port never answers', () => {
      const view = a2sView(
        { visible: null, reason: 'timeout', last_success_at: null },
        { licensed_server: true },
      );
      expect(view).toEqual({
        state: 'good',
        label: 'в списке серверов',
        detail: 'Squad 10.x не отвечает на запросы Steam, список идёт через EOS',
      });
    });

    it('says so for a password protected server', () => {
      expect(
        a2sView(
          { visible: null, reason: 'timeout' },
          { licensed_server: true, password_protected: true },
        ),
      ).toMatchObject({ state: 'good', label: 'в списке, с паролем' });
    });

    it('shows a licensed server before the first A2S check too', () => {
      expect(a2sView(null, { licensed_server: true })).toMatchObject({ state: 'good' });
    });

    it('warns about a server without a licence, which is not in the browser', () => {
      expect(a2sView({ visible: null, reason: 'timeout' }, { licensed_server: false })).toEqual({
        state: 'warn',
        label: 'сервер без лицензии',
        detail: 'в списке серверов не виден',
      });
    });

    it('lets a real A2S answer win over the flags', () => {
      expect(a2sView({ visible: true }, { licensed_server: false })).toMatchObject({
        label: 'отвечает',
      });
      expect(
        a2sView({ visible: false, last_success_at: AT }, { licensed_server: true }),
      ).toMatchObject({
        label: 'скрыт в списке серверов',
      });
    });

    it('falls back to the plain no-answer warning when the flags are unknown', () => {
      expect(a2sView({ visible: null, reason: 'timeout' }, {})).toMatchObject({
        label: 'запрос не отвечает',
      });
      expect(a2sView(null, {})).toBeNull();
    });
  });
});

describe('currentMapName', () => {
  const answered = { visible: true, map: 'Gorodok_RAAS_v1' };

  it('prefers the map RCON reports', () => {
    expect(currentMapName('Narva_AAS_v1', answered)).toBe('Narva_AAS_v1');
  });

  it('falls back to the A2S map when RCON names none', () => {
    expect(currentMapName(undefined, answered)).toBe('Gorodok_RAAS_v1');
    expect(currentMapName('', answered)).toBe('Gorodok_RAAS_v1');
  });

  it('is null when neither source names a map', () => {
    expect(currentMapName(undefined, null)).toBeNull();
    expect(currentMapName(undefined, undefined)).toBeNull();
    expect(currentMapName(undefined, { visible: null })).toBeNull();
  });
});
