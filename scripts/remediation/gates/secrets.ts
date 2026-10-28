/**
 * Gate 11 (plan.md 3.5): gitleaks finds no secret in the commits between base and head. Uses the
 * verifier's own `.github/gitleaks.toml` (the one `scripts/pre-push-checklist.sh` uses), so a
 * change cannot relax the rules it is judged by.
 */
import path from 'node:path';
import { type CommandLog, commandFields, type Gate, runLogged } from './context.ts';

export const secretsGate: Gate = {
  id: 11,
  name: 'secrets',
  run(context) {
    const log: CommandLog[] = [];
    const argv = [
      'gitleaks',
      'git',
      '--config',
      path.join(context.toolRoot, '.github/gitleaks.toml'),
      '--no-banner',
      '--redact',
      '--exit-code',
      '1',
      '--log-opts',
      `${context.base}..${context.head}`,
    ];
    const result = runLogged(context, log, argv, context.root);
    return {
      id: this.id,
      name: this.name,
      status: result.status === 0 ? 'pass' : 'fail',
      ...commandFields(log),
    };
  },
};
