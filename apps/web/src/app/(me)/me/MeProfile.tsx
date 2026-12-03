import {
  Badge,
  ButtonLink,
  Card,
  CardHeader,
  Code,
  EmptyState,
  PageContainer,
} from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import type { Me } from '@/lib/session-model';
import { initials, roleKindLabel, roleScope } from './profile-model';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="truncate text-[13px] text-ink">{children}</dd>
    </div>
  );
}

/**
 * Nothing to do in the panel yet: no usable permission and no role. While the
 * panel has no owner every login looks like this, and the backend does not say
 * whether the claim is open (`POST /setup/claim-token` answers the same `404`
 * for a wrong token and a closed claim), so the card offers both ways out.
 */
function NoAccessCard({ steamId }: { steamId: string }) {
  return (
    <Card>
      <div className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-[15px] font-medium text-ink">Панель ещё не настроена?</h2>
          <p className="text-[13px] text-ink-2">
            У вашего аккаунта пока нет ролей. Если панель только что установлена и владелец ещё не
            назначен, назначьте его кодом настройки — после повторного входа через Steam вы станете
            владельцем. Иначе попросите администратора выдать вам роль по SteamID{' '}
            <Code>{steamId}</Code>.
          </p>
        </div>
        <ButtonLink href="/setup" variant="primary">
          Назначить владельца
        </ButtonLink>
      </div>
    </Card>
  );
}

/**
 * Self-service profile, rendered from the session the layout already loaded
 * (`GET /me` and `GET /me/permissions`), so it makes no request of its own and
 * has no error state. Replaces the old «Мой VIP» block: garnison-backend has no
 * `/me/role`; roles, including special ones such as VIP, come with
 * `/me/permissions`.
 */
export function MeProfile({ me }: { me: Me }) {
  const roles = me.roles ?? [];
  const hasAccess = me.permissions.length > 0 || roles.length > 0;
  const session = me.session ?? null;
  return (
    <PageContainer width="reading">
      <Card>
        <div className="flex items-center gap-4">
          <span
            aria-hidden="true"
            className="grid size-14 shrink-0 place-items-center rounded-card bg-raised text-lg font-medium text-accent-ink"
          >
            {initials(me.canonical_name)}
          </span>
          <div className="min-w-0 space-y-1">
            <h1 className="truncate text-lg font-medium text-ink">{me.canonical_name}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral" size="sm">
                Вход через Steam
              </Badge>
              {hasAccess ? (
                <Badge tone="good" size="sm">
                  Есть доступ к панели
                </Badge>
              ) : (
                <Badge tone="warn" size="sm">
                  Нет доступа к панели
                </Badge>
              )}
            </div>
          </div>
        </div>
        <dl className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
          <Field label="SteamID64">
            <Code>{me.steam_id64 || '—'}</Code>
          </Field>
          <Field label="Вход выполнен">{session ? formatDateTimeRu(session.login_at) : '—'}</Field>
          {session ? (
            <Field label="Опасные действия без повторного входа">
              {new Date(session.dangerous_until).getTime() > Date.now()
                ? `до ${formatDateTimeRu(session.dangerous_until)}`
                : 'нужен повторный вход через Steam'}
            </Field>
          ) : null}
        </dl>
      </Card>

      {hasAccess ? null : <NoAccessCard steamId={me.steam_id64 ?? '—'} />}

      <Card padding="none">
        <CardHeader title="Мои роли" count={roles.length} />
        {roles.length === 0 ? (
          <EmptyState
            title="Ролей нет"
            description="Роли состава и особые роли (например, VIP) появятся здесь, когда их выдадут."
          />
        ) : (
          <ul className="divide-y divide-line">
            {roles.map((role) => (
              <li
                key={role.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-[13px] font-medium text-ink">{role.role_name}</p>
                  <p className="text-xs text-ink-3">
                    {roleScope(role)} ·{' '}
                    {role.expires_at ? `до ${formatDateTimeRu(role.expires_at)}` : 'бессрочно'}
                  </p>
                </div>
                <Badge tone={role.role_kind === 'staff' ? 'accent' : 'neutral'} size="sm">
                  {roleKindLabel(role)}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}
