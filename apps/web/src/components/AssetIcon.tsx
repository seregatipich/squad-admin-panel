'use client';

import { vehicleIconSrc, weaponIconSrc } from '@/lib/squad-assets';

/**
 * Иконка ассета Squad рядом с подписью. Возвращает `null`, если для сырого
 * имени (`BP_Weapon_AK74_C`) иконки нет — вызывающий код тогда печатает
 * просто текст, без пустого плейсхолдера.
 */
export function AssetIcon({
  kind,
  asset,
  size = 'md',
}: {
  kind: 'weapon' | 'vehicle';
  asset: string | null | undefined;
  size?: 'sm' | 'md';
}) {
  const src = kind === 'weapon' ? weaponIconSrc(asset) : vehicleIconSrc(asset);
  if (!src) return null;
  // Оружие — 256x128 (2:1), техника — 128x128 (1:1): ширины у них разные,
  // чтобы квадратные иконки не разбивали выравнивание строки по высоте.
  const dims =
    kind === 'weapon'
      ? size === 'sm'
        ? 'h-3.5 w-7'
        : 'h-4 w-8'
      : size === 'sm'
        ? 'size-4'
        : 'size-5';
  return (
    // biome-ignore lint/performance/noImgElement: static icon from public/
    <img
      src={src}
      alt={asset ?? ''}
      title={asset ?? ''}
      className={`${dims} shrink-0 object-contain`}
    />
  );
}
