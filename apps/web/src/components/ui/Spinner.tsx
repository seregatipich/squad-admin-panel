'use client';

/**
 * Индикатор выполнения. Ширина фиксированная и `shrink-0`, поэтому соседний
 * текст не сжимается и не переносится, пока действие идёт.
 * `prefers-reduced-motion` обрабатывается глобально в `globals.css`.
 */
export function Spinner({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      fill="none"
      className={`size-3.5 shrink-0 animate-spin${className ? ` ${className}` : ''}`}
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeOpacity="0.3" strokeWidth="2" />
      <path
        d="M14.5 8A6.5 6.5 0 0 0 8 1.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
