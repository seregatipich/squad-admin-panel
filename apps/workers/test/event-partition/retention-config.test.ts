import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RETENTION,
  loadRetentionConfig,
} from '../../src/event-partition/retention-config.js';

describe('loadRetentionConfig', () => {
  it('keeps today’s windows when nothing is set', () => {
    expect(loadRetentionConfig({})).toEqual(DEFAULT_RETENTION);
    expect(DEFAULT_RETENTION).toEqual({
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
    });
  });

  it('treats blank values as unset', () => {
    expect(
      loadRetentionConfig({ EVENTS_RETENTION_MONTHS: '  ', CHAT_MESSAGES_RETENTION_MONTHS: '' }),
    ).toEqual(DEFAULT_RETENTION);
  });

  it('reads every window from its variable', () => {
    expect(
      loadRetentionConfig({
        EVENTS_RETENTION_MONTHS: '12',
        DIAGNOSTIC_EVENTS_RETENTION_DAYS: '3',
        SCHEDULED_TASK_RUNS_RETENTION_DAYS: '60',
        ALERT_EVENTS_DELIVERED_RETENTION_DAYS: '14',
        ALERT_EVENTS_RETENTION_DAYS: '180',
        ADMINS_CFG_SYNC_OUTBOX_RETENTION_DAYS: '10',
        CHAT_COMMAND_INVOCATIONS_RETENTION_DAYS: '45',
        AUTOMATION_RUNS_RETENTION_DAYS: '46',
        MEDIA_UPLOAD_TOKENS_RETENTION_DAYS: '2',
        BAN_APPEAL_IP_AFTER_DECISION_DAYS: '5',
        BAN_APPEAL_IP_AFTER_SUBMISSION_DAYS: '15',
        CHAT_MESSAGES_RETENTION_MONTHS: '6',
        COMBAT_EVENTS_RETENTION_MONTHS: '3',
        PLAYER_SESSIONS_RETENTION_MONTHS: '36',
      }),
    ).toEqual({
      eventsMonths: 12,
      diagnosticEventsDays: 3,
      scheduledTaskRunsDays: 60,
      alertEventsDeliveredDays: 14,
      alertEventsDays: 180,
      adminsCfgSyncOutboxDays: 10,
      chatCommandInvocationsDays: 45,
      automationRunsDays: 46,
      mediaUploadTokensDays: 2,
      banAppealIpAfterDecisionDays: 5,
      banAppealIpAfterSubmissionDays: 15,
      chatMessagesMonths: 6,
      combatEventsMonths: 3,
      playerSessionsMonths: 36,
    });
  });

  it('accepts 0 only for the opt-in windows, where it keeps everything', () => {
    expect(loadRetentionConfig({ CHAT_MESSAGES_RETENTION_MONTHS: '0' }).chatMessagesMonths).toBe(0);
    expect(() => loadRetentionConfig({ EVENTS_RETENTION_MONTHS: '0' })).toThrow(
      /EVENTS_RETENTION_MONTHS must be an integer between 1 and 1200/,
    );
    expect(() => loadRetentionConfig({ ALERT_EVENTS_RETENTION_DAYS: '0' })).toThrow(
      /ALERT_EVENTS_RETENTION_DAYS must be an integer between 1 and 36500/,
    );
  });

  it.each([
    ['EVENTS_RETENTION_MONTHS', '24 months'],
    ['DIAGNOSTIC_EVENTS_RETENTION_DAYS', '-1'],
    ['MEDIA_UPLOAD_TOKENS_RETENTION_DAYS', '1.5'],
    ['AUTOMATION_RUNS_RETENTION_DAYS', '36501'],
    ['COMBAT_EVENTS_RETENTION_MONTHS', '1201'],
    ['PLAYER_SESSIONS_RETENTION_MONTHS', '-3'],
    ['BAN_APPEAL_IP_AFTER_DECISION_DAYS', 'soon'],
  ])('rejects %s=%s at startup instead of pruning or keeping data by accident', (name, value) => {
    expect(() => loadRetentionConfig({ [name]: value })).toThrow(new RegExp(name));
  });
});
