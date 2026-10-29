import type { Diag } from '@squad/diag';
import { LogIngestor } from './parser/ingest.js';

type IngestorParams = ConstructorParameters<typeof LogIngestor>[0];

/** What the worker reacts to; the parser's own reports are emitted as diagnostics here. */
export type IngestorReactions = Pick<
  IngestorParams,
  'serverId' | 'beaconPort' | 'onMatch' | 'onChat' | 'onCombat' | 'onVehicle'
>;

/**
 * Builds the `LogIngestor` of one tail. `prime` feeds a line that a previous process already
 * handled (the context window of a resumed container tail, see `tail.ts`): the parser rebuilds its
 * state from it while every callback is muted, the line-family canary counts nothing and its
 * envelopes are discarded. The parser calls its callbacks synchronously inside `ingest`, so muting
 * for the duration of the call is enough.
 *
 * @param diag receives `parser_error`, `parser.line_family` and `squad.log.fatal`.
 * @returns the ingestor and its priming entry point.
 */
export function createPrimableIngestor(
  diag: Diag,
  reactions: IngestorReactions,
): { ingestor: LogIngestor; prime: (line: string) => void } {
  const { serverId } = reactions;
  let priming = false;
  const live = <T>(callback: ((value: T) => void) | undefined) =>
    callback &&
    ((value: T) => {
      if (!priming) callback(value);
    });
  const ingestor = new LogIngestor({
    serverId,
    beaconPort: reactions.beaconPort,
    onParseError: live((report) => {
      void diag.emit({
        component: 'worker-log-ingest',
        kind: 'parser_error',
        severity: 'warn',
        serverId,
        message: report.errorMessage,
        payload: {
          lineSample: report.lineSample,
          regex: report.regex,
          errorMessage: report.errorMessage,
        },
      });
    }),
    onLineFamily: live((report) => {
      void diag.emit({
        component: 'worker-log-ingest',
        kind: 'parser.line_family',
        severity: report.matched * 2 >= report.seen ? 'info' : 'warn',
        serverId,
        message: `${report.family}: ${report.matched} of ${report.seen} lines read${report.recovered ? ' (recovered)' : ''}`,
        payload: {
          family: report.family,
          seen: report.seen,
          matched: report.matched,
          ...(report.recovered ? { recovered: true } : {}),
        },
      });
    }),
    onSquadFatal: live((report) => {
      void diag.emit({
        component: 'worker-log-ingest',
        kind: 'squad.log.fatal',
        severity: 'fatal',
        serverId,
        message: report.message.slice(0, 200),
        payload: {
          ts: report.ts,
          file: report.file,
          line: report.line,
          raw: report.raw.slice(0, 500),
        },
      });
    }),
    onMatch: live(reactions.onMatch),
    onChat: live(reactions.onChat),
    onCombat: live(reactions.onCombat),
    onVehicle: live(reactions.onVehicle),
    isPriming: () => priming,
  });
  const prime = (line: string) => {
    priming = true;
    try {
      ingestor.ingest(line);
    } finally {
      priming = false;
    }
  };
  return { ingestor, prime };
}
