/**
 * Двухбуквенный код страны ISO 3166-1 alpha-2 для подписи локации
 * (`"ru"` → `"RU"`), или `null`, когда кода нет.
 *
 * Вместо emoji-флагов панель показывает код: глиф флага на Windows не
 * отрисовывается вовсе, а код читается везде одинаково. Делится между
 * `LocationSection` и `GeoAnomaliesSection`.
 */
export function countryCodeLabel(countryCode: string | null): string | null {
  if (!countryCode || countryCode.length !== 2) return null;
  const upper = countryCode.toUpperCase();
  const valid = [...upper].every((ch) => ch >= 'A' && ch <= 'Z');
  return valid ? upper : null;
}
