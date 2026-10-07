import { describe, expect, it } from 'vitest';
// Статический импорт: модуль грузится на этапе collect, а не на часах теста.
// Динамический `await import` внутри it() конкурирует с трансформацией ~90
// файлов сьюта и на медленной машине не укладывается в 5-секундный таймаут.
import MetricHistoryChart from './MetricHistoryChart';

describe('MetricHistoryChart', () => {
  it('exports a default React component function', () => {
    expect(typeof MetricHistoryChart).toBe('function');
  });
});
