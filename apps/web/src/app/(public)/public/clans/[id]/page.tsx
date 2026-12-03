import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Card, EmptyState, PageContainer, PageHeader } from '@/components/ui';
import { getPublicClan } from '../clan-data';

export const dynamic = 'force-dynamic';

interface PublicClanPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PublicClanPageProps): Promise<Metadata> {
  try {
    const clan = await getPublicClan((await params).id);
    if (!clan) return { title: 'Клан' };
    const description = `Клан ${clan.name} [${clan.tag}]: состав.`;
    return { title: clan.name, description, openGraph: { title: clan.name, description } };
  } catch {
    return { title: 'Клан' };
  }
}

/**
 * Public, no-session clan page (`GET /public/clans/{id}`): tag, name and members by nickname.
 * garnison-backend publishes nothing else about a clan, so there is no description, activity,
 * statistics or match history.
 */
export default async function PublicClanPage({ params }: PublicClanPageProps) {
  const { id } = await params;
  const clan = await getPublicClan(id);
  if (!clan) notFound();

  return (
    <PageContainer>
      <PageHeader
        title={clan.name}
        subtitle={`Тег: ${clan.tag} · участников: ${clan.members.length}`}
        backHref="/public/clans"
        backLabel="К списку кланов"
      />
      <Card padding="none">
        {clan.members.length === 0 ? (
          <EmptyState title="В клане пока никого нет." />
        ) : (
          <ul aria-label="Состав клана" className="divide-y divide-line">
            {clan.members.map((member) => (
              <li key={member.player_id} className="px-4 py-2 text-sm">
                {member.name ?? 'Без ника'}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
