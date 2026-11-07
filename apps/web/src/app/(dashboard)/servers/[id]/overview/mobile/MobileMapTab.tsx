'use client';

import { MapWidget } from '../../map-widget';

/** Карта на телефоне: те же действия, кнопки виджета уже на всю ширину карточки. */
export function MobileMapTab({
  serverId,
  canChangeMap,
}: {
  serverId: string;
  canChangeMap: boolean;
}) {
  return <MapWidget serverId={serverId} canChangeMap={canChangeMap} />;
}
