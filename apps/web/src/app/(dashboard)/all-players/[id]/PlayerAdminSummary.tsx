'use client';

import {
  Badge,
  Button,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  InlineBanner,
  Skeleton,
  StatTile,
} from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import { useSectionResource } from '@/lib/use-section-resource';

const ACTION_TYPES = ['warn', 'kick', 'ban'] as const;
type SummaryActionType = (typeof ACTION_TYPES)[number];

const ACTION_LABEL: Record<SummaryActionType, string> = {
  warn: 'Предупреждение',
  kick: 'Кик',
  ban: 'Бан',
};

interface ActionTally {
  total: number;
  last_30d: number;
}

/** `GET /api/v1/players/:playerId/moderation-summary`. */
export interface ModerationSummary {
  warn: ActionTally;
  kick: ActionTally;
  ban: ActionTally;
  active_ban: { permanent: boolean } | null;
  last_action: { action_type: SummaryActionType; reason: string | null; created_at: string } | null;
}

export function buildModerationSummaryApiPath(playerId: string): string {
  return `/api/v1/players/${encodeURIComponent(playerId)}/moderation-summary`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTally(value: unknown): value is ActionTally {
  return isRecord(value) && typeof value.total === 'number' && typeof value.last_30d === 'number';
}

function isActionType(value: unknown): value is SummaryActionType {
  return typeof value === 'string' && (ACTION_TYPES as readonly string[]).includes(value);
}

function isLastAction(value: unknown): value is ModerationSummary['last_action'] {
  if (value === null) return true;
  return (
    isRecord(value) &&
    isActionType(value.action_type) &&
    (value.reason === null || typeof value.reason === 'string') &&
    typeof value.created_at === 'string'
  );
}

function isActiveBan(value: unknown): value is ModerationSummary['active_ban'] {
  return value === null || (isRecord(value) && typeof value.permanent === 'boolean');
}

/**
 * Validates the summary body before it is rendered.
 *
 * @returns The summary, or `null` for a body of any other shape (shown as a load error).
 */
export function parseModerationSummary(json: unknown): ModerationSummary | null {
  if (!isRecord(json)) return null;
  const { warn, kick, ban, active_ban, last_action } = json;
  if (!isTally(warn) || !isTally(kick) || !isTally(ban)) return null;
  if (!isActiveBan(active_ban) || !isLastAction(last_action)) return null;
  return { warn, kick, ban, active_ban, last_action };
}

/**
 * «Сводка»: the first thing a moderator reads on the card — whether a ban is in force, how many
 * warns, kicks and bans the player has (all time, with the last 30 days underneath) and the latest
 * of them. Reverted actions are not counted. Hides itself for a viewer the API refuses.
 */
export function PlayerAdminSummary({ playerId }: { playerId: string }) {
  const { data, loading, hidden, errorMessage, refresh } = useSectionResource(
    buildModerationSummaryApiPath(playerId),
    { parse: parseModerationSummary },
  );

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader title="Сводка" actions={data ? <BanStatus summary={data} /> : null} />
      <CardBody className="space-y-4">
        {errorMessage ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить сводку"
            description={errorMessage}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : null}

        {loading && !data ? (
          <Skeleton variant="card" label="Загрузка сводки" />
        ) : data ? (
          <>
            <CardGrid cols={3}>
              <TallyTile label="Предупреждения" tally={data.warn} tone="warn" />
              <TallyTile label="Кики" tally={data.kick} tone="warn" />
              <TallyTile label="Баны" tally={data.ban} tone="crit" />
            </CardGrid>
            <p className="text-[13px] text-ink-2">
              {data.last_action ? (
                <>
                  <span className="text-ink-3">Последнее наказание: </span>
                  {ACTION_LABEL[data.last_action.action_type]} ·{' '}
                  {formatDateTimeRu(data.last_action.created_at)}
                  {data.last_action.reason ? ` · ${data.last_action.reason}` : null}
                </>
              ) : (
                <span className="text-ink-3">Наказаний нет.</span>
              )}
            </p>
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}

function BanStatus({ summary }: { summary: ModerationSummary }) {
  if (!summary.active_ban) {
    return (
      <Badge tone="good" size="sm">
        Не забанен
      </Badge>
    );
  }
  return (
    <Badge tone="crit" size="sm">
      {summary.active_ban.permanent ? 'Забанен навсегда' : 'Забанен'}
    </Badge>
  );
}

function TallyTile({
  label,
  tally,
  tone,
}: {
  label: string;
  tally: ActionTally;
  tone: 'warn' | 'crit';
}) {
  return (
    <StatTile
      size="sm"
      label={label}
      value={tally.total}
      tone={tally.total > 0 ? tone : 'neutral'}
      hint={`30 дней: ${tally.last_30d}`}
    />
  );
}
