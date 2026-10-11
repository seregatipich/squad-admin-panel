/**
 * BCP-47 tag used for `Intl` formatting of dates, times and numbers.
 *
 * The panel is Russian-only, so there is one tag. A bare `toLocaleString()`
 * renders in the *browser's* locale, so the same timestamp comes out
 * `8/23/2026, 11:35:00 AM` on one machine and `23.08.2026, 11:35:00` on the
 * next, regardless of the panel's own language.
 */
export const INTL_LOCALE = 'ru-RU';
