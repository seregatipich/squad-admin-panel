// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMACH_DURATION_MS, PERMACH_SOUND_URL } from './permach';

let triggerPermach: typeof import('./permach').triggerPermach;

const audioInstances: FakeAudio[] = [];
const play = vi.fn<() => Promise<void>>();

class FakeAudio {
  currentTime = 0;
  constructor(public src: string) {
    audioInstances.push(this);
  }
  play = play;
}

function stubReducedMotion(reduced: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: reduced && query === '(prefers-reduced-motion: reduce)',
    })),
  );
}

// The audio element is cached per module instance, so each test loads a fresh module.
beforeEach(async () => {
  vi.resetModules();
  ({ triggerPermach } = await import('./permach'));
  vi.useFakeTimers();
  audioInstances.length = 0;
  play.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('Audio', FakeAudio);
  stubReducedMotion(false);
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.className = '';
});

describe('triggerPermach', () => {
  it('plays the permach sound', () => {
    triggerPermach();
    expect(audioInstances.at(-1)?.src).toBe(PERMACH_SOUND_URL);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('reuses one audio element for every later ban and restarts it from the beginning', () => {
    triggerPermach();
    const created = audioInstances.length;
    const element = audioInstances.at(-1) as FakeAudio;
    element.currentTime = 1.4;

    triggerPermach();
    triggerPermach();

    expect(audioInstances).toHaveLength(created);
    expect(element.currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(3);
  });

  it('does not create an AudioContext or amplify the sound', () => {
    const audioContext = vi.fn();
    vi.stubGlobal('AudioContext', audioContext);
    vi.stubGlobal('webkitAudioContext', audioContext);
    triggerPermach();
    expect(audioContext).not.toHaveBeenCalled();
  });

  it('swallows an autoplay rejection', async () => {
    const blocked = Promise.reject(new DOMException('blocked', 'NotAllowedError'));
    const handled = vi.spyOn(blocked, 'catch');
    play.mockReturnValue(blocked);

    expect(() => triggerPermach()).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);

    expect(handled).toHaveBeenCalledTimes(1);
    expect(document.body.classList.contains('permach-shake')).toBe(true);
  });

  it('shakes the page for the length of the sound and then stops', () => {
    triggerPermach();
    expect(document.body.classList.contains('permach-shake')).toBe(true);

    vi.advanceTimersByTime(PERMACH_DURATION_MS - 1);
    expect(document.body.classList.contains('permach-shake')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(document.body.classList.contains('permach-shake')).toBe(false);
  });

  it('a second ban during the shake extends it instead of cutting it short', () => {
    triggerPermach();
    vi.advanceTimersByTime(PERMACH_DURATION_MS - 500);
    triggerPermach();

    vi.advanceTimersByTime(600);
    expect(document.body.classList.contains('permach-shake')).toBe(true);
    vi.advanceTimersByTime(PERMACH_DURATION_MS);
    expect(document.body.classList.contains('permach-shake')).toBe(false);
  });

  it('skips the shake but still plays the sound under prefers-reduced-motion', () => {
    stubReducedMotion(true);
    triggerPermach();
    expect(document.body.classList.contains('permach-shake')).toBe(false);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('shakes when the browser has no matchMedia', () => {
    vi.stubGlobal('matchMedia', undefined);
    triggerPermach();
    expect(document.body.classList.contains('permach-shake')).toBe(true);
  });
});
