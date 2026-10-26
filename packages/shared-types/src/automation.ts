import { z } from 'zod';
import {
  RCON_LAYER_ID_PATTERN,
  RCON_OPERATOR_COMMAND_ARG_COUNTS,
  rconOperatorCommandNameSchema,
} from './rcon-commands.js';

/**
 * Automation trigger engine contracts.
 *
 * A rule pairs one condition (of {@link AUTOMATION_CONDITION_TYPES}) with one
 * action (of {@link AUTOMATION_ACTION_TYPES}). The `condition`/`action` jsonb
 * columns are validated against the discriminated schemas below both at the API
 * boundary (`apps/api/src/routes/automation-rules.ts`) and by the evaluation
 * engine (`evaluate` in `./automation-engine.js`, re-exported by
 * `apps/workers/src/automation/rules/engine.ts`).
 */

export const AUTOMATION_CONDITION_TYPES = [
  'chat_keyword',
  'player_count',
  'time_of_day',
  'player_flag',
] as const;
export type AutomationConditionType = (typeof AUTOMATION_CONDITION_TYPES)[number];

export const AUTOMATION_ACTION_TYPES = ['rcon_command', 'kick', 'warn', 'notify_admin'] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

/**
 * Outcome recorded for a single rule evaluation/firing. `matched`/`no_match`
 * are dry-run test outcomes; `executed`/`failed`/`skipped` are real firings.
 * `packages/db/test/automation-constants.test.ts` fails when this list differs from the one the
 * `automation_runs.status` check constraint is built from
 * (`packages/db/src/schema/automation-rules.ts`).
 */
export const AUTOMATION_RUN_STATUSES = [
  'matched',
  'no_match',
  'executed',
  'failed',
  'skipped',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const AUTOMATION_NOTIFY_CHANNELS = ['email', 'webpush'] as const;
export type AutomationNotifyChannel = (typeof AUTOMATION_NOTIFY_CHANNELS)[number];

/** Maximum single-line text worker-rcon accepts for AdminWarn/AdminKick reason. */
const RCON_TEXT_MAX = 300;

export const chatKeywordConditionSchema = z.strictObject({
  keyword: z.string().trim().min(1).max(128),
  match: z.enum(['contains', 'exact', 'word']).default('contains'),
  caseSensitive: z.boolean().default(false),
});
export type ChatKeywordCondition = z.infer<typeof chatKeywordConditionSchema>;

export const playerCountConditionSchema = z.strictObject({
  operator: z.enum(['gte', 'lte', 'gt', 'lt', 'eq']).default('gte'),
  threshold: z.number().int().min(0).max(200),
});
export type PlayerCountCondition = z.infer<typeof playerCountConditionSchema>;

function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * A daily time window expressed as minutes-since-midnight in `timezone`.
 * `endMinute < startMinute` denotes a window that wraps past midnight (e.g.
 * 23:00–02:00). `weekdays` (0=Sunday … 6=Saturday) optionally restricts the
 * window to specific days; omitted means every day.
 */
export const timeOfDayConditionSchema = z.strictObject({
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(0).max(1439),
  // An unknown zone makes Intl.DateTimeFormat throw at evaluation time, which
  // the engine treats as "no match" — so reject it here, at save time.
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isKnownTimeZone, 'unknown IANA timezone')
    .default('UTC'),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
});
export type TimeOfDayCondition = z.infer<typeof timeOfDayConditionSchema>;

export const playerFlagConditionSchema = z.strictObject({
  flag: z.string().trim().min(1).max(64),
  present: z.boolean().default(true),
});
export type PlayerFlagCondition = z.infer<typeof playerFlagConditionSchema>;

/**
 * An operator RCON command. `args` must carry exactly the count worker-rcon
 * requires for `command` ({@link RCON_OPERATOR_COMMAND_ARG_COUNTS}), each
 * non-blank, and the layer argument of `AdminChangeLayer` / `AdminSetNextLayer`
 * must be a Squad layer id ({@link RCON_LAYER_ID_PATTERN}): worker-rcon refuses
 * anything else, and the run is then recorded as `failed` (`invalid_request`, which a later
 * attempt cannot fix).
 */
export const rconCommandActionSchema = z
  .strictObject({
    command: rconOperatorCommandNameSchema,
    args: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  })
  .superRefine((value, ctx) => {
    const expected = RCON_OPERATOR_COMMAND_ARG_COUNTS[value.command];
    if (value.args.length !== expected) {
      ctx.addIssue({
        code: 'custom',
        path: ['args'],
        message: `${value.command} expects exactly ${expected} argument(s)`,
      });
      return;
    }
    const isLayerCommand =
      value.command === 'AdminChangeLayer' || value.command === 'AdminSetNextLayer';
    if (isLayerCommand && !value.args.every((arg) => RCON_LAYER_ID_PATTERN.test(arg))) {
      ctx.addIssue({
        code: 'custom',
        path: ['args', 0],
        message: `${value.command} expects a Squad layer id such as Kohat_RAAS_v2`,
      });
    }
  });
export type RconCommandAction = z.infer<typeof rconCommandActionSchema>;

export const kickActionSchema = z.strictObject({
  // Required: worker-rcon refuses `AdminKick` with a blank reason.
  reason: z.string().trim().min(1).max(RCON_TEXT_MAX),
});
export type KickAction = z.infer<typeof kickActionSchema>;

export const warnActionSchema = z.strictObject({
  message: z.string().trim().min(1).max(RCON_TEXT_MAX),
});
export type WarnAction = z.infer<typeof warnActionSchema>;

export const notifyAdminActionSchema = z.strictObject({
  message: z.string().trim().min(1).max(512),
  channels: z.array(z.enum(AUTOMATION_NOTIFY_CHANNELS)).max(2).default([]),
});
export type NotifyAdminAction = z.infer<typeof notifyAdminActionSchema>;

export interface AutomationConditionConfigs {
  chat_keyword: ChatKeywordCondition;
  player_count: PlayerCountCondition;
  time_of_day: TimeOfDayCondition;
  player_flag: PlayerFlagCondition;
}

export interface AutomationActionConfigs {
  rcon_command: RconCommandAction;
  kick: KickAction;
  warn: WarnAction;
  notify_admin: NotifyAdminAction;
}

// Typing each table entry with its config shape makes swapping two keys a compile error.
const CONDITION_SCHEMAS: {
  [T in AutomationConditionType]: z.ZodType<AutomationConditionConfigs[T], unknown>;
} = {
  chat_keyword: chatKeywordConditionSchema,
  player_count: playerCountConditionSchema,
  time_of_day: timeOfDayConditionSchema,
  player_flag: playerFlagConditionSchema,
};

const ACTION_SCHEMAS: {
  [T in AutomationActionType]: z.ZodType<AutomationActionConfigs[T], unknown>;
} = {
  rcon_command: rconCommandActionSchema,
  kick: kickActionSchema,
  warn: warnActionSchema,
  notify_admin: notifyAdminActionSchema,
};

/** Validates a raw `condition` jsonb against the schema for its `condition_type`; the result is typed by `type`. */
export function parseAutomationCondition<T extends AutomationConditionType>(
  type: T,
  raw: unknown,
): z.ZodSafeParseResult<AutomationConditionConfigs[T]> {
  return CONDITION_SCHEMAS[type].safeParse(raw);
}

/** Validates a raw `action` jsonb against the schema for its `action_type`; the result is typed by `type`. */
export function parseAutomationAction<T extends AutomationActionType>(
  type: T,
  raw: unknown,
): z.ZodSafeParseResult<AutomationActionConfigs[T]> {
  return ACTION_SCHEMAS[type].safeParse(raw);
}
