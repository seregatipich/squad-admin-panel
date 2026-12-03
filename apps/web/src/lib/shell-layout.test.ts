import { describe, expect, it } from 'vitest';
import { shellContentClass, shellHeaderHeight } from './shell-layout';

describe('shellContentClass', () => {
  it('centres the shell column and caps it at the full page width', () => {
    expect(shellContentClass).toContain('mx-auto');
    expect(shellContentClass).toContain('max-w-[1600px]');
    expect(shellContentClass).toContain('sm:px-6');
  });

  it('keeps the header band tall enough for the wordmark', () => {
    expect(shellHeaderHeight).toBe('3rem');
  });
});
