import { describe, expect, it } from 'vitest';
import { splitDockerTimestamp } from '../src/docker-log-line.js';

describe('splitDockerTimestamp', () => {
  it.each([
    [
      '2026-10-29T08:00:00.123456789Z [2026.10.29-08.00.00:123][ 1]LogSquad: x',
      {
        timestamp: '2026-10-29T08:00:00.123456789Z',
        text: '[2026.10.29-08.00.00:123][ 1]LogSquad: x',
      },
    ],
    ['2026-10-29T11:00:00+03:00 hello', { timestamp: '2026-10-29T11:00:00+03:00', text: 'hello' }],
    ['2026-10-29T08:00:00Z', { timestamp: '2026-10-29T08:00:00Z', text: '' }],
    ['plain line', { timestamp: undefined, text: 'plain line' }],
  ])('splits %j', (line, expected) => {
    expect(splitDockerTimestamp(line)).toEqual(expected);
  });
});
