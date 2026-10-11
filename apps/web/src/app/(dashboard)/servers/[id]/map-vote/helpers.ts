import type { ApiError } from '@/lib/api';

/** One candidate row of the GAME-1 map-vote editor, as returned by `GET /map-vote`. */
export interface MapVoteCandidate {
  layer: string;
  map: string | null;
  gamemode: string | null;
  weight: number;
  enabled: boolean;
  deprecated: boolean;
}

/** Combined state of `GET /map-vote`. */
export interface MapVoteResponse {
  enabled: boolean;
  selection: 'weighted_random' | 'least_recently_played';
  layer_cooldown: number;
  map_cooldown: number;
  broadcast_template: string | null;
  can_edit: boolean;
  candidates: MapVoteCandidate[];
}

/** What the next auto-pick would consider and choose. */
export interface PreviewResponse {
  eligible: Array<{ layer: string; weight: number; probability: number }>;
  excluded: Array<{ layer: string; reason: string }>;
  would_pick: string | null;
}

/** One recorded auto-pick. */
export interface PickRow {
  id: string;
  match_id: string;
  layer: string;
  selection: string;
  applied: boolean;
  failure_reason: string | null;
  created_at: string;
}

/** One saved version of the map-vote rules and pool. */
export interface VersionRow {
  id: string;
  sha256: string;
  parent_version_id: string | null;
  author: string | null;
  message: string | null;
  created_at: string;
}

/** A layer of the catalog the pool is picked from. */
export interface CatalogLayer {
  id: string;
  name: string;
  map: string;
  gamemode: string;
  deprecated: boolean;
}

/**
 * Editable map-vote settings, camelCase page state for `PUT /map-vote/settings`.
 * The cooldowns stay the raw text of their inputs: `Number('')` is `0`, so an
 * emptied field would otherwise be saved as a valid cooldown of zero matches.
 */
export interface MapVoteSettingsForm {
  enabled: boolean;
  selection: 'weighted_random' | 'least_recently_played';
  layerCooldown: string;
  mapCooldown: string;
  broadcastTemplate: string;
}

/**
 * A candidate row in the editor: the server's row with the weight kept as the
 * raw text of its input, validated on submit (see {@link MapVoteSettingsForm}).
 */
export type CandidateDraft = Omit<MapVoteCandidate, 'weight'> & { weight: string };

/** Turns the candidates of `GET /map-vote` into editor rows. */
export function toCandidateDrafts(candidates: readonly MapVoteCandidate[]): CandidateDraft[] {
  return candidates.map((candidate) => ({ ...candidate, weight: String(candidate.weight) }));
}

/**
 * Parses the text of a whole-number input. `Number()` alone would turn an empty
 * or blank string into `0` and `'1e1'` into `10`, so only plain digits count.
 *
 * @returns The number, or `NaN` when the text is not a plain non-negative integer.
 */
export function parseWholeNumber(raw: string): number {
  return /^\d+$/.test(raw.trim()) ? Number(raw) : Number.NaN;
}

/** Weight must be an integer in 1..100 (mirrors the API/DB constraint). */
export function isValidWeight(weight: number): boolean {
  return Number.isInteger(weight) && weight >= 1 && weight <= 100;
}

/** Cooldowns accept integers 0..20 (mirrors the API schema). */
export function isValidCooldown(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 20;
}

/**
 * Validates the candidate list before `PUT /map-vote/candidates`.
 * Returns a Russian error message, or null when the list is valid.
 */
export function validateCandidates(candidates: readonly CandidateDraft[]): string | null {
  for (const candidate of candidates) {
    if (!isValidWeight(parseWholeNumber(candidate.weight))) {
      return `Вес слоя «${candidate.layer}» должен быть целым числом от 1 до 100.`;
    }
  }
  return null;
}

/**
 * Validates the settings form before `PUT /map-vote/settings`.
 * Enabling auto-selection requires at least one saved, enabled candidate:
 * `enabledCandidateCount` counts what the server has, not the editor rows.
 */
export function validateSettings(
  form: MapVoteSettingsForm,
  enabledCandidateCount: number,
): string | null {
  if (
    !isValidCooldown(parseWholeNumber(form.layerCooldown)) ||
    !isValidCooldown(parseWholeNumber(form.mapCooldown))
  ) {
    return 'Кулдауны должны быть целыми числами от 0 до 20.';
  }
  if (form.broadcastTemplate.length > 300) {
    return 'Шаблон объявления не длиннее 300 символов.';
  }
  if (form.enabled && enabledCandidateCount === 0) {
    return 'Нельзя включить автовыбор без включённых кандидатов — добавьте и сохраните хотя бы один слой.';
  }
  return null;
}

/**
 * Builds the `PUT /map-vote/settings` body (empty template becomes null).
 * Call it after {@link validateSettings}: the cooldowns are parsed, not checked.
 */
export function buildSettingsPayload(form: MapVoteSettingsForm): {
  enabled: boolean;
  selection: 'weighted_random' | 'least_recently_played';
  layer_cooldown: number;
  map_cooldown: number;
  broadcast_template: string | null;
} {
  return {
    enabled: form.enabled,
    selection: form.selection,
    layer_cooldown: parseWholeNumber(form.layerCooldown),
    map_cooldown: parseWholeNumber(form.mapCooldown),
    broadcast_template: form.broadcastTemplate.trim() === '' ? null : form.broadcastTemplate,
  };
}

/**
 * Builds the `PUT /map-vote/candidates` body from the current editor rows.
 * Call it after {@link validateCandidates}: the weights are parsed, not checked.
 */
export function buildCandidatesPayload(
  candidates: readonly CandidateDraft[],
  confirmDeprecated: boolean,
): {
  candidates: Array<{ layer: string; weight: number; enabled: boolean }>;
  confirm_deprecated?: boolean;
} {
  const body: {
    candidates: Array<{ layer: string; weight: number; enabled: boolean }>;
    confirm_deprecated?: boolean;
  } = {
    candidates: candidates.map((c) => ({
      layer: c.layer,
      weight: parseWholeNumber(c.weight),
      enabled: c.enabled,
    })),
  };
  if (confirmDeprecated) body.confirm_deprecated = true;
  return body;
}

/** Appends a catalog layer as a new candidate; duplicates are ignored. */
export function addCandidate(
  candidates: readonly CandidateDraft[],
  layer: { name: string; map: string; gamemode: string; deprecated: boolean },
): CandidateDraft[] {
  if (candidates.some((c) => c.layer === layer.name)) return [...candidates];
  return [
    ...candidates,
    {
      layer: layer.name,
      map: layer.map,
      gamemode: layer.gamemode,
      weight: '1',
      enabled: true,
      deprecated: layer.deprecated,
    },
  ];
}

/** Removes the candidate at `index`. */
export function removeCandidateAt(
  candidates: readonly CandidateDraft[],
  index: number,
): CandidateDraft[] {
  return candidates.filter((_, i) => i !== index);
}

const ERROR_LABELS: Record<string, string> = {
  deprecated_layer_confirmation_required:
    'В списке есть устаревшие слои — подтвердите их использование и повторите.',
  unknown_layer: 'Слоя нет в каталоге.',
  duplicate_layer: 'Слой указан в списке дважды.',
  forbidden: 'Недостаточно прав для этого действия.',
  settings_not_found: 'Настройки сервера не найдены.',
  no_enabled_candidates:
    'Автовыбор не может работать без включённых кандидатов — оставьте в пуле хотя бы один включённый слой или выключите автовыбор.',
};

const PICK_FAILURE_LABELS: Record<string, string> = {
  depot_update: 'пропущен: на сервере идёт обновление игры',
  rcon_enqueue_failed: 'команда на сервер не отправлена (RCON)',
};

/**
 * Russian label for why an auto-pick was not applied, so the worker's code
 * (`depot_update`, `rcon_enqueue_failed`) never reaches the operator.
 *
 * @param reason `failure_reason` of a pick row; `null` when the worker recorded none.
 */
export function describePickFailure(reason: string | null): string {
  return (reason && PICK_FAILURE_LABELS[reason]) || 'не применён';
}

/**
 * Turns a failed map-vote API answer into a Russian message: known error
 * codes get their own text (with the offending layer name when the API sends
 * one), everything else falls back to a generic message with the HTTP status.
 */
export function describeApiError(error: ApiError): string {
  const body = error.jsonBody<{ error?: unknown; layer?: unknown }>();
  const label = typeof body?.error === 'string' ? ERROR_LABELS[body.error] : undefined;
  if (!label) return `Не удалось выполнить запрос (HTTP ${error.status}).`;
  return typeof body?.layer === 'string' ? `${label} Слой: ${body.layer}.` : label;
}
