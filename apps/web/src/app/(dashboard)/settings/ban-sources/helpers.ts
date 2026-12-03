import {
  type BanSourceRequest,
  type BanSourceView,
  SOURCE_FORMATS,
  SOURCE_REACTIONS,
  SOURCE_TRUSTS,
  type SourceFormat,
  type SourceReaction,
  type SourceTrust,
  SYNC_INTERVAL_MAX,
  SYNC_INTERVAL_MIN,
} from '@/lib/data/external-bans';

export const FORMAT_LABELS: Record<SourceFormat, string> = {
  squad_bans_cfg: 'Squad Bans.cfg',
  battlemetrics_json: 'BattleMetrics JSON',
  json_generic: 'JSON (generic)',
  csv: 'CSV',
};

export const TRUST_LABELS: Record<SourceTrust, string> = {
  trusted: 'Доверенный',
  normal: 'Обычный',
  low: 'Низкий',
};

export const REACTION_LABELS: Record<SourceReaction, string> = {
  none: 'Ничего',
  alert: 'Алерт',
  kick: 'Кик (только доверенный)',
};

export { SOURCE_FORMATS, SOURCE_REACTIONS, SOURCE_TRUSTS };

/** Whether the format reads its columns from a `field_map`. */
export function usesFieldMap(format: SourceFormat): boolean {
  return format === 'json_generic' || format === 'csv';
}

export interface SourceForm {
  name: string;
  url: string;
  authHeader: string;
  /** Edit only: send `auth_header: ""`, which removes the stored header. */
  clearAuth: boolean;
  format: SourceFormat;
  /** JSON object text, `json_generic` and `csv` only. */
  fieldMap: string;
  trust: SourceTrust;
  reaction: SourceReaction;
  interval: string;
  enabled: boolean;
}

export const EMPTY_FORM: SourceForm = {
  name: '',
  url: '',
  authHeader: '',
  clearAuth: false,
  format: 'squad_bans_cfg',
  fieldMap: '',
  trust: 'normal',
  reaction: 'alert',
  interval: '60',
  enabled: true,
};

export function formFromSource(source: BanSourceView): SourceForm {
  return {
    name: source.name,
    url: '',
    authHeader: '',
    clearAuth: false,
    format: source.format,
    fieldMap: source.field_map ? JSON.stringify(source.field_map, null, 2) : '',
    trust: source.trust,
    reaction: source.reaction,
    interval: String(source.sync_interval_minutes),
    enabled: source.enabled,
  };
}

/** The request body for the form, or the first problem in Russian. */
export function requestFromForm(
  form: SourceForm,
  mode: 'create' | 'edit',
): { ok: true; body: BanSourceRequest } | { ok: false; error: string } {
  const name = form.name.trim();
  if (!name) return { ok: false, error: 'Укажите название источника.' };
  const url = form.url.trim();
  if (mode === 'create' && !url)
    return { ok: false, error: 'Укажите адрес списка (http или https).' };
  const interval = Number(form.interval);
  if (!Number.isInteger(interval) || interval < SYNC_INTERVAL_MIN || interval > SYNC_INTERVAL_MAX) {
    return {
      ok: false,
      error: `Интервал синхронизации — целое число минут от ${SYNC_INTERVAL_MIN} до ${SYNC_INTERVAL_MAX}.`,
    };
  }
  if (form.reaction === 'kick' && form.trust !== 'trusted') {
    return { ok: false, error: 'Кик возможен только для доверенного источника.' };
  }
  let fieldMap: Record<string, string> | null = null;
  if (usesFieldMap(form.format) && form.fieldMap.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(form.fieldMap);
    } catch {
      return { ok: false, error: 'Соответствие колонок должно быть корректным JSON.' };
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !Object.values(parsed).every((value) => typeof value === 'string')
    ) {
      return {
        ok: false,
        error: 'Соответствие колонок — объект вида {"steam_id": "колонка в списке"}.',
      };
    }
    fieldMap = parsed as Record<string, string>;
  }
  const authHeader = form.clearAuth ? '' : form.authHeader.trim();
  return {
    ok: true,
    body: {
      name,
      ...(url ? { url } : {}),
      ...(authHeader || form.clearAuth ? { auth_header: authHeader } : {}),
      format: form.format,
      field_map: fieldMap,
      trust: form.trust,
      reaction: form.reaction,
      sync_interval_minutes: interval,
      enabled: form.enabled,
    },
  };
}

/** The request that flips `enabled` and keeps every other stored field (`PUT` replaces the source). */
export function requestWithEnabled(source: BanSourceView, enabled: boolean): BanSourceRequest {
  return {
    name: source.name,
    format: source.format,
    field_map: source.field_map,
    trust: source.trust,
    reaction: source.reaction,
    sync_interval_minutes: source.sync_interval_minutes,
    enabled,
  };
}

/** Outcome of the last sync attempt in words. */
export function syncStatusLabel(status: string | null): string {
  if (status === null) return 'ещё не запускалась';
  if (status === 'ok') return 'успешно';
  if (status === 'refused_mass_revoke') return 'отклонена: список резко сократился, баны не сняты';
  return `ошибка: ${status}`;
}
