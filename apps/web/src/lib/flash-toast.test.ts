import { afterEach, describe, expect, it, vi } from 'vitest';
import { flashToast, getFlashToasts } from './flash-toast';

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('flashToast', () => {
  it('shows a message for two seconds and does not stack the same one', () => {
    vi.useFakeTimers();
    flashToast('Скопировано');
    flashToast('Скопировано');
    expect(getFlashToasts().map((toast) => toast.message)).toEqual(['Скопировано']);
    vi.advanceTimersByTime(1999);
    expect(getFlashToasts()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(getFlashToasts()).toHaveLength(0);
  });
});
