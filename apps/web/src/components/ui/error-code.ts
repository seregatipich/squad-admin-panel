/**
 * Технический код в тексте ошибки («HTTP 503», «(HTTP 409)»), отделённый от человеческой причины.
 *
 * Спека редизайна §1.6: в сообщении об ошибке читается причина, а код идёт мелким моноширинным
 * текстом справа — для поддержки, а не для оператора. Примитив не придумывает текст: если без кода
 * от сообщения ничего не осталось, `reason` пуст и подпись решает вызывающий.
 */
const HTTP_CODE = /\s*[:—–-]?\s*\(?\bHTTP\s(\d{3})\b\)?(?::\s*)?/;

export function splitErrorCode(text: string): { reason: string; code: string | null } {
  const match = HTTP_CODE.exec(text);
  if (!match) return { reason: text, code: null };
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  const joiner = before && after && !/^[.,;!?]/.test(after) ? ': ' : '';
  const reason = `${before}${joiner}${after}`
    .replace(/\s*\(\s*\)/g, '')
    .replace(/[\s:—–-]+$/, '')
    .trim();
  return { reason: /^[.\s]*$/.test(reason) ? '' : reason, code: `HTTP ${match[1]}` };
}
