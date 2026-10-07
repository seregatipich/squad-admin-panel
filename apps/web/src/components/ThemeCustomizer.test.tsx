// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeCustomizer } from './ThemeCustomizer';

/**
 * Node 25+ defines its own `localStorage` global that is `undefined` without
 * `--localstorage-file` and shadows happy-dom's, so the tests install an
 * in-memory Storage instead of relying on the environment's.
 */
function createMemoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => Array.from(items.keys())[index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, String(value));
    },
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  const root = document.documentElement;
  root.style.removeProperty('--color-accent');
  root.style.removeProperty('--color-accent-ink');
  root.style.removeProperty('--color-accent-dim');
  root.style.removeProperty('font-size');
  root.style.removeProperty('--radius-card');
  root.style.removeProperty('--font-sans');
  root.style.removeProperty('--color-bg');
});

describe('ThemeCustomizer', () => {
  it('opens the dialog when the paintbrush button is clicked', () => {
    render(<ThemeCustomizer />);
    fireEvent.click(screen.getByRole('button', { name: 'Оформление панели' }));
    const dialog = document.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.hasAttribute('open')).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Оформление' })).toBeInTheDocument();
  });

  it('applies an accent preset to the root CSS variables on click', () => {
    render(<ThemeCustomizer />);
    fireEvent.click(screen.getByRole('button', { name: 'Оформление панели' }));
    fireEvent.click(screen.getByRole('button', { name: /Синий/ }));
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#6d9ec4');
  });

  it('scales the UI through the root font size so rem-based text follows', () => {
    render(<ThemeCustomizer />);
    fireEvent.click(screen.getByRole('button', { name: 'Оформление панели' }));
    fireEvent.click(screen.getByRole('button', { name: 'Очень крупный' }));
    expect(document.documentElement.style.fontSize).toBe('19.2px');
  });

  it('applies the whole Swiss look with one click', () => {
    render(<ThemeCustomizer />);
    fireEvent.click(screen.getByRole('button', { name: 'Оформление панели' }));
    fireEvent.click(screen.getByRole('button', { name: /Швейцарский стиль/ }));
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--color-bg')).toBe('#ffffff');
    expect(root.style.getPropertyValue('--color-accent')).toBe('#d52b1e');
    expect(root.style.getPropertyValue('--radius-card')).toBe('0px');
    expect(root.style.getPropertyValue('--font-sans')).toContain('Helvetica');
  });

  it('stores radius and font in the pre-paint snapshot', () => {
    render(<ThemeCustomizer />);
    fireEvent.click(screen.getByRole('button', { name: 'Оформление панели' }));
    fireEvent.click(screen.getByRole('button', { name: 'Мягкие' }));
    const snapshot = JSON.parse(localStorage.getItem('sq-theme-css') ?? '{}');
    expect(snapshot.vars['--radius-card']).toBe('14px');
  });

  it('restores the saved preset from localStorage on mount', () => {
    localStorage.setItem('sq-theme', JSON.stringify({ accent: 'amber', scale: '1.1' }));
    render(<ThemeCustomizer />);
    expect(document.documentElement.style.getPropertyValue('--color-accent')).toBe('#c9a45c');
    expect(document.documentElement.style.fontSize).toBe('17.6px');
  });
});
