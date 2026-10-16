/** Served from `public/audio`, 2.07 s long. */
export const PERMACH_SOUND_URL = '/audio/permach.m4a';

/** A little longer than the sound; `body.permach-shake` in `globals.css` runs the same 2100 ms. */
export const PERMACH_DURATION_MS = 2100;

const SHAKE_CLASS = 'permach-shake';

let sound: HTMLAudioElement | null = null;
let shakeTimer: ReturnType<typeof setTimeout> | undefined;

function playSound() {
  sound ??= new Audio(PERMACH_SOUND_URL);
  sound.currentTime = 0;
  // A browser that blocks autoplay rejects the promise; the ban itself is already applied.
  sound.play().catch(() => {});
}

function shakeScreen() {
  const prefersReducedMotion =
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  if (prefersReducedMotion) return;

  document.body.classList.add(SHAKE_CLASS);
  clearTimeout(shakeTimer);
  shakeTimer = setTimeout(() => document.body.classList.remove(SHAKE_CLASS), PERMACH_DURATION_MS);
}

/**
 * Marks the moment an account-level permanent ban has been applied: plays the sound and shakes the
 * page. The caller decides when it is deserved (the API reported the ban applied); this function
 * only produces the effect. One `HTMLAudioElement` is created lazily and restarted for every ban,
 * the sound is not amplified, and the shake is skipped under `prefers-reduced-motion: reduce`.
 */
export function triggerPermach() {
  playSound();
  shakeScreen();
}
