'use client';

import Link from 'next/link';
import { Card, CardHeader } from '@/components/ui';
import type { ActiveRole } from '@/lib/data/dto';
import { usePlayerNames } from '@/lib/use-player-names';
import { useApiResource } from '@/lib/use-polled-resource';
import { type CoplayPartner, coplayUrl, parseCoplayPartners } from './coplay';
import { StarGlyph } from './profile-icons';

/** How many partners the «Часто играет с» card shows as chips. */
const COPLAY_CHIPS = 5;

/** The card header's link, in the accent colour: it is the clickable thing of the header. */
export function CardLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      className="whitespace-nowrap text-xs font-medium text-accent no-underline hover:brightness-110"
    >
      {children}
    </Link>
  );
}

const NOTE = 'px-4 py-3 text-xs text-ink-3';

/**
 * «Роли»: the names of the player's active role assignments from the dossier (`ActiveRole`);
 * `null` when the caller may not read roles. Server and term are not shown (TeamLead decision). The history is behind
 * «Лог →» (the audit journal).
 */
export function RolesCard({ roles }: { roles: ActiveRole[] | null | undefined }) {
  return (
    <Card as="section" padding="none">
      <CardHeader title="Роли" actions={<CardLink href="/audit">Лог →</CardLink>} />
      {roles === undefined ? (
        <div className={NOTE}>Загрузка…</div>
      ) : roles === null ? (
        <div className={NOTE}>Нет права смотреть роли</div>
      ) : roles.length > 0 ? (
        <ul aria-label="Действующие роли">
          {roles.map((role) => (
            <li
              key={role.assignment_id}
              className="flex h-9 items-center gap-2 border-b border-line px-4 text-ink last:border-b-0"
            >
              <StarGlyph className="size-3 shrink-0 text-ink-3" />
              <span>{role.role}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className={NOTE}>Нет действующих ролей</div>
      )}
    </Card>
  );
}

/** «Часто играет с»: name chips without numbers; each opens the online comparison. */
export function CoplayCard({ playerId }: { playerId: string }) {
  const read = useApiResource<CoplayPartner[]>(coplayUrl(playerId), { parse: parseCoplayPartners });
  const partners = read.data ?? [];
  // `last_name` is `null` until the player has a recorded connection: resolve only those ids
  // (≤ COPLAY_CHIPS lookups, cached per page load by `usePlayerNames`).
  const unnamedIds = partners
    .slice(0, COPLAY_CHIPS)
    .filter((partner) => partner.last_name === null)
    .map((partner) => partner.player_id);
  const partnerNames = usePlayerNames(unnamedIds);

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Часто играет с"
        actions={
          <CardLink href={`/players/${playerId}/compare`}>
            {partners.length > 0 ? `Все ${partners.length} →` : 'Все →'}
          </CardLink>
        }
      />
      {read.errorMessage ? (
        <div className="px-4 py-3 text-xs text-crit-ink">{read.errorMessage}</div>
      ) : !read.data ? (
        <div className={NOTE}>Загрузка…</div>
      ) : partners.length === 0 ? (
        <div className={NOTE}>Пока не с кем сравнить</div>
      ) : (
        <ul className="flex flex-wrap gap-2 px-4 py-3">
          {partners.slice(0, COPLAY_CHIPS).map((partner) => (
            <li key={partner.player_id}>
              <Link
                className="inline-block rounded-sm border border-line bg-raised px-2 py-0.5 text-xs text-ink no-underline transition-colors hover:border-line-2"
                href={`/players/${playerId}/compare?other=${partner.player_id}`}
              >
                {partner.last_name ??
                  partnerNames.get(partner.player_id) ??
                  `игрок #${partner.player_id}`}
                <span className="sr-only"> — сравнить онлайн</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
