/** Результат разбора числового поля формы. */
export type ParsedNumber = { ok: true; value: number } | { ok: false; message: string };

/**
 * Разбирает целое число из строки поля ввода.
 *
 * Поля хранят сырую строку, а не число: `Number('')` равно 0, и пустое поле
 * молча уходило бы в API нулём (порт 0, ноль игроков). Строку превращают в
 * число один раз, при отправке формы, и пустое поле отвечает понятной ошибкой.
 *
 * @param raw Текущее значение поля.
 * @param label Название поля для текста ошибки.
 * @param min Наименьшее допустимое значение.
 * @param max Наибольшее допустимое значение.
 * @returns Число или русское сообщение, что именно не так.
 */
export function parseWholeNumber(
  raw: string,
  label: string,
  min: number,
  max: number,
): ParsedNumber {
  const text = raw.trim();
  if (text === '') return { ok: false, message: `«${label}»: поле не заполнено.` };
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, message: `«${label}»: введите целое число от ${min} до ${max}.` };
  }
  return { ok: true, value };
}
