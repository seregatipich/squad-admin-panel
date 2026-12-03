import { describe, expect, it } from 'vitest';
import { buildFleetFocus, type FleetFocusInput } from './fleet-focus';

function input(overrides: Partial<FleetFocusInput> = {}): FleetFocusInput {
  return {
    alerts: [],
    healthLevel: 'healthy',
    healthReasons: [],
    playersOnline: 42,
    runningCount: 1,
    serversLoading: false,
    serversError: false,
    ...overrides,
  };
}

describe('buildFleetFocus', () => {
  it('answers a healthy fleet with one calm sentence', () => {
    const focus = buildFleetFocus(input());
    expect(focus.tone).toBe('calm');
    expect(focus.title).toBe('Всё в норме');
    expect(focus.summary).toBe('42 игрока на 1 сервере. Тревог нет.');
    expect(focus.items).toEqual([]);
  });

  it('does not call a stopped fleet healthy', () => {
    const focus = buildFleetFocus(input({ playersOnline: 0, runningCount: 0 }));
    expect(focus.tone).toBe('calm');
    expect(focus.title).toBe('Серверы остановлены');
    expect(focus.summary).toBe('Игроков онлайн нет — ни один сервер не запущен.');
  });

  it('does not claim the fleet is stopped while the server list is still loading', () => {
    const focus = buildFleetFocus(
      input({ playersOnline: 0, runningCount: 0, serversLoading: true }),
    );
    expect(focus.title).toBe('Смотрим');
    expect(focus.summary).toBe('Состояние серверов ещё считается.');
  });

  it('puts a critical host in the verdict even when the alert list is empty', () => {
    const focus = buildFleetFocus(
      input({ healthLevel: 'critical', healthReasons: ['bridge disconnected'] }),
    );
    expect(focus.tone).toBe('critical');
    expect(focus.title).toBe('Нужно вмешательство');
    expect(focus.items).toEqual(['bridge disconnected']);
  });

  it('lists a failed server poll as the thing to deal with', () => {
    const focus = buildFleetFocus(
      input({ alerts: ['Серверы: не удалось получить список'], serversError: true }),
    );
    expect(focus.tone).toBe('critical');
    expect(focus.items).toEqual(['Серверы: не удалось получить список']);
  });

  it('keeps a host warning quieter than a failure', () => {
    const focus = buildFleetFocus(
      input({ healthLevel: 'warning', healthReasons: ['cpu 91%', 'ram 90%'] }),
    );
    expect(focus.tone).toBe('warning');
    expect(focus.title).toBe('Есть предупреждения');
    expect(focus.summary).toBe('2 сигнала');
    expect(focus.items).toEqual(['cpu 91%', 'ram 90%']);
  });

  it('does not repeat the bridge once an alert already names it', () => {
    const focus = buildFleetFocus(
      input({
        alerts: ['Bridge: нет соединения'],
        healthLevel: 'critical',
        healthReasons: ['bridge disconnected'],
      }),
    );
    expect(focus.items).toEqual(['Bridge: нет соединения']);
  });

  it('says the servers are up when the host has not reported yet', () => {
    const focus = buildFleetFocus(input({ healthLevel: 'unknown', healthReasons: [] }));
    expect(focus.tone).toBe('calm');
    expect(focus.title).toBe('Серверы работают');
    expect(focus.summary).toContain('Метрики хоста ещё не пришли');
  });
});
