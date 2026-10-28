/**
 * Gate 7 (plan.md 3.5): typecheck and Biome for what the change touches.
 *
 * - `pnpm turbo run typecheck --filter=<name>…` for every touched workspace package with a
 *   `typecheck` script (Turbo builds their dependencies first);
 * - `pnpm run typecheck:scripts` when a `scripts/**.ts` file changed;
 * - `pnpm exec biome check` on the changed files that still exist;
 * - `go vet ./...` and `go test -race -count=1 ./...` in `apps/bridge` when it changed.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  type CommandLog,
  commandFields,
  type Gate,
  type GateContext,
  packageDirOf,
  runLogged,
} from './context.ts';

const BIOME_FILE = /\.(?:[cm]?[jt]sx?|json|jsonc|css)$/;

interface PackageJson {
  name?: string;
  scripts?: Record<string, string>;
}

function readPackage(root: string, dir: string): PackageJson {
  const file = path.join(root, dir, 'package.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as PackageJson) : {};
}

/** Names of the touched workspace packages that define a `typecheck` script. */
function typecheckPackages(context: GateContext, files: readonly string[]): string[] {
  const names = new Set<string>();
  for (const file of files) {
    if (file.startsWith('apps/bridge/')) continue;
    const dir = packageDirOf(context.root, file);
    const manifest = dir ? readPackage(context.root, dir) : {};
    if (manifest.name && manifest.scripts?.typecheck) names.add(manifest.name);
  }
  return [...names].sort();
}

/** Every command the gate runs, with its working directory, in order. */
function staticCommands(context: GateContext): Array<{ argv: string[]; cwd: string }> {
  const files = context.changes.map((change) => change.path);
  const existing = files.filter((file) => existsSync(path.join(context.root, file)));
  const commands: Array<{ argv: string[]; cwd: string }> = [];
  const packages = typecheckPackages(context, existing);
  if (packages.length > 0) {
    const filters = packages.map((name) => `--filter=${name}`);
    commands.push({ argv: ['pnpm', 'turbo', 'run', 'typecheck', ...filters], cwd: context.root });
  }
  const rootScripts = readPackage(context.root, '.').scripts ?? {};
  if (rootScripts['typecheck:scripts'] && files.some((file) => /^scripts\/.+\.ts$/.test(file))) {
    commands.push({ argv: ['pnpm', 'run', 'typecheck:scripts'], cwd: context.root });
  }
  const biomeFiles = existing.filter((file) => BIOME_FILE.test(file));
  if (biomeFiles.length > 0) {
    commands.push({
      argv: ['pnpm', 'exec', 'biome', 'check', '--no-errors-on-unmatched', ...biomeFiles],
      cwd: context.root,
    });
  }
  if (files.some((file) => file.startsWith('apps/bridge/'))) {
    const bridge = path.join(context.root, 'apps/bridge');
    commands.push({ argv: ['go', 'vet', './...'], cwd: bridge });
    commands.push({ argv: ['go', 'test', '-race', '-count=1', './...'], cwd: bridge });
  }
  return commands;
}

export const staticChecksGate: Gate = {
  id: 7,
  name: 'typecheck and biome',
  run(context) {
    const commands = staticCommands(context);
    if (commands.length === 0) {
      return {
        id: this.id,
        name: this.name,
        status: 'not_applicable',
        details: { reason: 'no package, script, Biome-checked file or bridge file changed' },
      };
    }
    const log: CommandLog[] = [];
    const failed = commands.filter(
      (command) => runLogged(context, log, command.argv, command.cwd).status !== 0,
    );
    return {
      id: this.id,
      name: this.name,
      status: failed.length === 0 ? 'pass' : 'fail',
      ...commandFields(log),
      details: { failed: failed.map((command) => command.argv.join(' ')) },
    };
  },
};
