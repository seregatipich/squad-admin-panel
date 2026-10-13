import { TickTimeoutError } from '@squad/worker-kit';

/**
 * How long one scheduler sub-tick may run before the pass stops waiting for it. A restart task
 * waits up to two minutes for `containerStop`, so the bound is the 10 min statement timeout of
 * the worker database sessions, the same default the worker-kit runner gives a tick.
 */
export const SUB_TICK_TIMEOUT_MS = 10 * 60_000;

/** Where {@link createSubTickRunner} reports a sub-tick that failed, timed out or was skipped. */
export interface SubTickReporter {
  /** A sub-tick rejected, or ran past its deadline (a {@link TickTimeoutError}). */
  failed(name: string, err: Error): void;
  /** A sub-tick was not started because its previous run is still going. */
  skipped(name: string): void;
}

/**
 * Builds the runner of the scheduler's concurrent sub-ticks.
 *
 * Every sub-tick gets a deadline, so one that hangs (a stuck bridge call, a database lock) no
 * longer holds the pass, and with it the other five sub-ticks and the heartbeat progress, for as
 * long as it hangs. A timed-out sub-tick is not cancelled, it cannot be: the runner stops waiting
 * for it and does not start it again until it settles, because two overlapping runs of the same
 * sub-tick would dispatch the same due work twice (#999).
 *
 * @param timeoutMs - Deadline of one sub-tick run; defaults to {@link SUB_TICK_TIMEOUT_MS}.
 * @returns A function that runs the sub-ticks once and resolves with the results of those that
 *   completed, keyed by name. It never rejects.
 */
export function createSubTickRunner(
  report: SubTickReporter,
  timeoutMs: number = SUB_TICK_TIMEOUT_MS,
): (subTicks: Record<string, () => Promise<unknown>>) => Promise<Record<string, unknown>> {
  const stillRunning = new Set<string>();

  return async (subTicks) => {
    const results: Record<string, unknown> = {};
    await Promise.all(
      Object.entries(subTicks).map(async ([name, run]) => {
        if (stillRunning.has(name)) {
          report.skipped(name);
          return;
        }
        stillRunning.add(name);
        const execution = Promise.resolve()
          .then(run)
          .finally(() => stillRunning.delete(name));
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new TickTimeoutError(timeoutMs)), timeoutMs);
        });
        try {
          results[name] = await Promise.race([execution, deadline]);
        } catch (err) {
          report.failed(name, err instanceof Error ? err : new Error(String(err)));
        } finally {
          clearTimeout(timer);
        }
      }),
    );
    return results;
  };
}
