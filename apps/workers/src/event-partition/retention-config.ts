import { integerEnv } from '@squad/worker-kit';

/**
 * Retention windows of `worker-event-partition`. Windows named `*Days` or
 * `*Months` are whole numbers of that unit; the `0` of an opt-in window means
 * "keep everything".
 */
export interface RetentionConfig {
  /** Months of `events` history kept before a monthly partition is dropped. */
  eventsMonths: number;
  /** Days of `diagnostic_events` kept before a daily partition is dropped. */
  diagnosticEventsDays: number;
  scheduledTaskRunsDays: number;
  alertEventsDeliveredDays: number;
  alertEventsDays: number;
  adminsCfgSyncOutboxDays: number;
  chatCommandInvocationsDays: number;
  automationRunsDays: number;
  mediaUploadTokensDays: number;
  banAppealIpAfterDecisionDays: number;
  banAppealIpAfterSubmissionDays: number;
  /** Months of `chat_messages` kept; 0 keeps everything. */
  chatMessagesMonths: number;
  /** Months of `combat_events` kept; 0 keeps everything. */
  combatEventsMonths: number;
  /** Months of `player_sessions` kept; 0 keeps everything. */
  playerSessionsMonths: number;
}

/** The windows in force when no variable is set; they match the pre-configurable constants. */
export const DEFAULT_RETENTION: RetentionConfig = {
  eventsMonths: 24,
  diagnosticEventsDays: 1,
  scheduledTaskRunsDays: 90,
  alertEventsDeliveredDays: 90,
  alertEventsDays: 365,
  adminsCfgSyncOutboxDays: 30,
  chatCommandInvocationsDays: 90,
  automationRunsDays: 90,
  mediaUploadTokensDays: 7,
  banAppealIpAfterDecisionDays: 30,
  banAppealIpAfterSubmissionDays: 90,
  chatMessagesMonths: 0,
  combatEventsMonths: 0,
  playerSessionsMonths: 0,
};

const MAX_DAYS = 36_500;
const MAX_MONTHS = 1_200;

/**
 * Reads the retention windows from the environment (see
 * docs/operations/environment-variables.md). An unset or blank variable keeps
 * the {@link DEFAULT_RETENTION} value.
 *
 * @param env - Environment to read from; defaults to `process.env`.
 * @throws Error when a window is not a whole number inside its bounds
 *   (1 to 36 500 days, 1 to 1 200 months; 0 is accepted only by the opt-in
 *   `CHAT_MESSAGES_`, `COMBAT_EVENTS_` and `PLAYER_SESSIONS_` windows), so a
 *   typo stops the worker at startup instead of silently pruning or keeping
 *   data.
 */
export function loadRetentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  const days = (name: string, fallback: number) =>
    integerEnv(name, fallback, { min: 1, max: MAX_DAYS }, env);
  const months = (name: string, fallback: number) =>
    integerEnv(name, fallback, { min: 1, max: MAX_MONTHS }, env);
  const optionalMonths = (name: string) => integerEnv(name, 0, { min: 0, max: MAX_MONTHS }, env);
  const d = DEFAULT_RETENTION;

  return {
    eventsMonths: months('EVENTS_RETENTION_MONTHS', d.eventsMonths),
    diagnosticEventsDays: days('DIAGNOSTIC_EVENTS_RETENTION_DAYS', d.diagnosticEventsDays),
    scheduledTaskRunsDays: days('SCHEDULED_TASK_RUNS_RETENTION_DAYS', d.scheduledTaskRunsDays),
    alertEventsDeliveredDays: days(
      'ALERT_EVENTS_DELIVERED_RETENTION_DAYS',
      d.alertEventsDeliveredDays,
    ),
    alertEventsDays: days('ALERT_EVENTS_RETENTION_DAYS', d.alertEventsDays),
    adminsCfgSyncOutboxDays: days(
      'ADMINS_CFG_SYNC_OUTBOX_RETENTION_DAYS',
      d.adminsCfgSyncOutboxDays,
    ),
    chatCommandInvocationsDays: days(
      'CHAT_COMMAND_INVOCATIONS_RETENTION_DAYS',
      d.chatCommandInvocationsDays,
    ),
    automationRunsDays: days('AUTOMATION_RUNS_RETENTION_DAYS', d.automationRunsDays),
    mediaUploadTokensDays: days('MEDIA_UPLOAD_TOKENS_RETENTION_DAYS', d.mediaUploadTokensDays),
    banAppealIpAfterDecisionDays: days(
      'BAN_APPEAL_IP_AFTER_DECISION_DAYS',
      d.banAppealIpAfterDecisionDays,
    ),
    banAppealIpAfterSubmissionDays: days(
      'BAN_APPEAL_IP_AFTER_SUBMISSION_DAYS',
      d.banAppealIpAfterSubmissionDays,
    ),
    chatMessagesMonths: optionalMonths('CHAT_MESSAGES_RETENTION_MONTHS'),
    combatEventsMonths: optionalMonths('COMBAT_EVENTS_RETENTION_MONTHS'),
    playerSessionsMonths: optionalMonths('PLAYER_SESSIONS_RETENTION_MONTHS'),
  };
}
