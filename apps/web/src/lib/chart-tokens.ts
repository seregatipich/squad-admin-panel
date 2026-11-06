/**
 * Цвета для графиков.
 *
 * SVG и recharts принимают только готовое значение цвета (`var(--color-*)` в `stroke` не пробрасывается), поэтому
 * значения продублированы здесь — единственное допустимое место. Они обязаны совпадать с `src/styles/globals.css`;
 * проверяется тестом.
 */

/** Оси, сетка и подписи — нейтральный слой под данными. */
export const CHART_AXIS = '#737373';
export const CHART_GRID = '#2e2e2e';
export const CHART_FRAME = '#3f3f3f';
export const CHART_SURFACE = '#1c1c1c';
export const CHART_BORDER = '#2e2e2e';

/**
 * Подсветка выбранного столбца: цвет текста (`ink`) с почти нулевой
 * непрозрачностью — лёгкая вуаль поверх фона, не спорящая с данными.
 */
export const CHART_HOVER = '#fafafa';
export const CHART_HOVER_OPACITY = 0.04;

/**
 * Серии по смыслу метрики.
 *
 * Цвет здесь категориальный, а не оценочный: зелёная линия CPU не значит
 * «всё хорошо», она значит «это CPU». Оценку даёт порог на шкале, а не оттенок.
 */
export const CHART_SERIES = {
  cpu: '#6fbf8a',
  ram: '#3ecf8e',
  disk: '#8a86a6',
  memory: '#8a86a6',
  rx: '#3ecf8e',
  tx: '#e0b15c',
} as const;

/** Заливка области под линией: данные читаются, фон не спорит с сеткой. */
export const CHART_AREA_OPACITY = 0.1;

/** Оформление всплывающей подсказки recharts. */
export const CHART_TOOLTIP_STYLE = {
  background: CHART_SURFACE,
  border: `1px solid ${CHART_BORDER}`,
  borderRadius: '6px',
  fontSize: '12px',
} as const;
