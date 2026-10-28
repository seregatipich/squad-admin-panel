// Every place that hands a string to the database unparameterised (`sql.raw(...)` in
// drizzle, `.unsafe(...)` in postgres.js) is a potential injection point. The sites
// below were reviewed one by one and none can carry request data. A new site fails
// this test until it is reviewed and added with its reason, and an entry whose code
// has moved or gone fails too, so the list cannot rot.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const scannedRoots = ['apps/api/src', 'packages/db/src'];

/**
 * Reviewed unparameterised call sites, keyed by `<file>::<argument text>` with
 * whitespace collapsed to single spaces. The value is why the argument cannot
 * carry request data.
 */
const REVIEWED_SITES: Readonly<Record<string, string>> = {
  'apps/api/src/routes/audit.ts::`SET LOCAL statement_timeout = ${AUDIT_VERIFY_LOCK_TTL_MS}`':
    'module constant (a number)',
  'apps/api/src/routes/audit.ts::AUDIT_CHAIN_COLUMNS_SQL':
    'module constant: the column list of the audit-chain verifier',
  'apps/api/src/lib/bounded-count.ts::`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`':
    'timeoutMs is typed number and passes through Math.trunc, so only digits (or NaN, a SQL error) can result',
  "apps/api/src/routes/public-banlist.ts::`'${unit}'`":
    'unit is a key of the constant BAN_LENGTH_UNIT_MILLISECONDS',
  'apps/api/src/routes/public-banlist.ts::String(ms)':
    'ms is a value of the constant BAN_LENGTH_UNIT_MILLISECONDS',
  'apps/api/src/routes/public-banlist.ts::String(BAN_LENGTH_UNIT_MILLISECONDS.d)':
    'module constant (a number)',
  "apps/api/src/routes/suspects.ts::descending ? '<' : '>'":
    'one of two literals chosen by a boolean; the cursor values stay bind parameters',
  "packages/db/src/schema/automation-rules.ts::AUTOMATION_RUN_STATUSES.map((status) => `'${status}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/schema/discord.ts::DISCORD_EVENT_TYPES.map((type) => `'${type}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/schema/discord.ts::DISCORD_TEMPLATE_LOCALE_VALUES.map((locale) => `'${locale}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/app-role.ts::`${verb} ROLE ${ident} WITH ${attributes} PASSWORD '${password}'`":
    'verb and attributes are literals; role and password are validated by appRoleFromEnv against [a-z0-9_] and [A-Za-z0-9_-]',
  "packages/db/src/schema/admins-cfg-sync-outbox.ts::ADMINS_CFG_RELOAD_OUTCOMES.map((outcome) => `'${outcome}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/schema/chat-commands.ts::CHAT_COMMAND_RESPONSE_SOURCES.map((source) => `'${source}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/schema/message-templates.ts::MESSAGE_TEMPLATE_CATEGORIES.map((category) => `'${category}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  "packages/db/src/schema/message-templates.ts::MESSAGE_TEMPLATE_LOCALES.map((locale) => `'${locale}'`).join(',')":
    'CHECK constraint built from a constant tuple',
  'packages/db/src/app-role.ts::`GRANT CONNECT ON DATABASE ${databaseIdent} TO ${ident}`':
    'databaseIdent is current_database() with embedded quotes doubled; ident is the validated role',
  'packages/db/src/app-role.ts::`GRANT USAGE ON SCHEMA public TO ${ident}`':
    'ident is the validated role',
  'packages/db/src/app-role.ts::`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ident}`':
    'ident is the validated role',
  'packages/db/src/app-role.ts::`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ident}`':
    'ident is the validated role',
  'packages/db/src/app-role.ts::`REVOKE UPDATE, DELETE, TRUNCATE ON ${table} FROM ${ident}`':
    'table comes from the constant APPEND_ONLY_TABLES; ident is the validated role',
  'packages/db/src/app-role.ts::`REVOKE UPDATE ON SEQUENCE audit_log_id_seq FROM ${ident}`':
    'the sequence name is a literal; ident is the validated role',
  'packages/db/src/app-role.ts::`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${ident}`':
    'ident is the validated role',
  'packages/db/src/app-role.ts::`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${ident}`':
    'ident is the validated role',
};

const CALL_PATTERN = /(?:\bsql\.raw|\.unsafe)\(/g;

/** Every non-test TypeScript file under `dir`, as repo-relative paths. */
function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(repoRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(relative);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative] : [];
  });
}

/**
 * Returns the text between the parenthesis that opens at `openIndex` and its
 * match, skipping parentheses inside string and template literals.
 */
function argumentText(source: string, openIndex: number): string {
  let depth = 0;
  let quote: string | null = null;
  let templateDepth = 0;
  for (let i = openIndex; i < source.length; i++) {
    const char = source.charAt(i);
    if (quote) {
      if (char === '\\') i++;
      else if (quote === '`' && char === '$' && source.charAt(i + 1) === '{') {
        templateDepth++;
        quote = null;
        i++;
      } else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '}' && templateDepth > 0) {
      templateDepth--;
      quote = '`';
    } else if (char === '(') depth++;
    else if (char === ')') {
      depth--;
      if (depth === 0) return source.slice(openIndex + 1, i);
    }
  }
  throw new Error('unbalanced parenthesis');
}

function findSites(): string[] {
  const sites: string[] = [];
  for (const file of scannedRoots.flatMap(sourceFiles)) {
    const source = readFileSync(path.join(repoRoot, file), 'utf8');
    for (const match of source.matchAll(CALL_PATTERN)) {
      const argument = argumentText(source, match.index + match[0].length - 1);
      // A multi-line call formatted with a trailing comma must key the same as its one-line form.
      sites.push(`${file}::${argument.replace(/\s+/g, ' ').trim().replace(/,$/, '')}`);
    }
  }
  return sites.sort();
}

describe('unparameterised SQL (sql.raw / .unsafe) call sites', () => {
  it('finds the call sites the allowlist was written against', () => {
    expect(findSites().length).toBeGreaterThan(10);
  });

  it('has no site outside the reviewed list', () => {
    const unreviewed = findSites().filter((site) => !(site in REVIEWED_SITES));
    expect(
      unreviewed,
      'new sql.raw / .unsafe call: pass request data as a bind parameter, or review the argument and add it to REVIEWED_SITES with the reason it is safe',
    ).toEqual([]);
  });

  it('has no reviewed entry that no longer exists in the code', () => {
    const found = new Set(findSites());
    expect(Object.keys(REVIEWED_SITES).filter((site) => !found.has(site))).toEqual([]);
  });
});
