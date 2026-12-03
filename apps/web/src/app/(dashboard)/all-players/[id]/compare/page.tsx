'use client';

import { use } from 'react';

import { InlineBanner, PageContainer, PageHeader } from '@/components/ui';
import { useDetailCrumb } from '@/lib/detail-crumb';
import { parsePlayerId } from '@/lib/ids';
import { CompareOnlineView } from './CompareOnlineView';

export default function ComparePlayerOnlinePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ other?: string | string[] }>;
}) {
  const { id: rawId } = use(params);
  const { other } = use(searchParams);
  const playerId = parsePlayerId(rawId);
  const requestedOther = parsePlayerId((Array.isArray(other) ? other[0] : other) ?? '');
  // Both ids end up in an API query; anything but a positive `players.id` is never used.
  const initialOther =
    requestedOther !== null && requestedOther !== playerId ? requestedOther : undefined;

  // Крошка «Игроки / Сравнение» вместо одной «Игроки» (§2.C).
  useDetailCrumb(`/all-players/${rawId}/compare`, 'Сравнение');

  if (playerId === null) {
    return (
      <PageContainer width="wide">
        <PageHeader
          title="Сравнение онлайна"
          backHref="/all-players"
          backLabel="К списку игроков"
        />
        <InlineBanner
          tone="crit"
          title="Некорректный идентификатор игрока"
          description="Ссылка повреждена: откройте игрока из списка."
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Сравнение онлайна"
        subtitle="Часы, когда оба игрока были на серверах одновременно."
        backHref={`/all-players/${playerId}`}
        backLabel="К игроку"
      />

      <CompareOnlineView playerId={playerId} initialOther={initialOther} />
    </PageContainer>
  );
}
