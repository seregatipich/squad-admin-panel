import { describe, expect, it } from 'vitest';
import { lifecycleConfirmBody } from './lifecycle-confirm';

describe('lifecycleConfirmBody', () => {
  it('names the player count before a stop', () => {
    expect(lifecycleConfirmBody('Альфа', 'stop', 12)).toBe(
      'Сервер «Альфа» будет остановлен. Сейчас на сервере игроков: 12 — их отключит от матча.',
    );
  });

  it('says restart for a restart', () => {
    expect(lifecycleConfirmBody('Альфа', 'restart', 3)).toContain('будет перезапущен');
  });

  it('says so when the server is empty', () => {
    expect(lifecycleConfirmBody('Альфа', 'stop', 0)).toBe(
      'Сервер «Альфа» будет остановлен. Сейчас на сервере никого нет.',
    );
  });

  it('admits an unknown player count instead of claiming the server is empty', () => {
    expect(lifecycleConfirmBody('Альфа', 'restart', null)).toBe(
      'Сервер «Альфа» будет перезапущен. Число игроков на сервере неизвестно.',
    );
  });
});
