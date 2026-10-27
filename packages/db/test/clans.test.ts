import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const RELEASE_DISBANDED_SQL = path.resolve(
  __dirname,
  '../drizzle/0118_clan_members_release_disbanded.sql',
);

const playerUuid = (n: number): string =>
  `000000${n.toString(16).padStart(2, '0')}-0000-4000-8000-000000000000`;

/** A fixed-length tuple, so `PLAYER_IDS[0]` is a `string` under `noUncheckedIndexedAccess`. */
const PLAYER_IDS: readonly [string, string, string, string, string, string, string, string] = [
  playerUuid(1),
  playerUuid(2),
  playerUuid(3),
  playerUuid(4),
  playerUuid(5),
  playerUuid(6),
  playerUuid(7),
  playerUuid(8),
];

let sql: ReturnType<typeof postgres>;

async function newClan(overrides: {
  name?: string;
  tags?: string[];
  maxPrioritySlots?: number;
}): Promise<string> {
  const id = randomUUID();
  await sql`
    INSERT INTO clans (id, name, tags, max_priority_slots)
    VALUES (
      ${id},
      ${overrides.name ?? `clan-${id.slice(0, 8)}`},
      ${overrides.tags ?? []},
      ${overrides.maxPrioritySlots ?? 10}
    )
  `;
  return id;
}

async function addMember(
  clanId: string,
  playerId: string,
  role: 'leader' | 'deputy' | 'member',
  hasPriority = false,
): Promise<void> {
  await sql`
    INSERT INTO clan_members (clan_id, player_id, member_role, has_priority)
    VALUES (${clanId}, ${playerId}, ${role}, ${hasPriority})
  `;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  for (const id of PLAYER_IDS) {
    await sql`
      INSERT INTO players (id, canonical_name, canonical_name_normalized)
      VALUES (${id}, ${`P-${id.slice(0, 8)}`}, ${`p-${id.slice(0, 8)}`})
      ON CONFLICT (id) DO NOTHING
    `;
  }
});

afterAll(async () => {
  if (!sql) return;
  await sql`TRUNCATE clan_members, clans CASCADE`;
  await sql`DELETE FROM players WHERE id = ANY(${[...PLAYER_IDS]})`;
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  if (!sql) return;
  await sql`TRUNCATE clan_members, clans CASCADE`;
});

describeIfDb('clan model constraints', () => {
  it('rejects adding a player to a second clan (one clan per player)', async () => {
    const clanA = await newClan({ name: 'Alpha' });
    const clanB = await newClan({ name: 'Bravo' });
    await addMember(clanA, PLAYER_IDS[0], 'leader');
    await expect(addMember(clanB, PLAYER_IDS[0], 'leader')).rejects.toThrow(
      /clan_members_player_unique_idx/,
    );
  });

  it('rejects a tag already owned by another active clan', async () => {
    await newClan({ name: 'Alpha', tags: ['ALPHA', 'A'] });
    await expect(newClan({ name: 'Bravo', tags: ['ALPHA'] })).rejects.toThrow(
      /tag "ALPHA" already belongs to another clan/,
    );
  });

  it('rejects a case- and bracket-variant of a taken tag (#1088)', async () => {
    // worker-clan-guard's matchProtectedTag treats "ABC", "[abc]" and "(abc)" as the same protected
    // tag, so the DB must too — otherwise a second clan could register a variant the exact-match
    // check let through, and the guard would then flag one clan's own members as impostors of the
    // other.
    await newClan({ name: 'Alpha', tags: ['ABC'] });
    await expect(newClan({ name: 'Bravo', tags: ['[abc]'] })).rejects.toThrow(
      /tag ".+" already belongs to another clan/,
    );
    await expect(newClan({ name: 'Charlie', tags: ['(ABC)'] })).rejects.toThrow(
      /tag ".+" already belongs to another clan/,
    );
  });

  it('rejects taking a taken tag via update', async () => {
    await newClan({ name: 'Alpha', tags: ['ALPHA'] });
    const clanB = await newClan({ name: 'Bravo', tags: ['BRAVO'] });
    await expect(sql`UPDATE clans SET tags = ${['ALPHA']} WHERE id = ${clanB}`).rejects.toThrow(
      /tag "ALPHA" already belongs to another clan/,
    );
  });

  it('frees a tag once the owning clan is soft-deleted', async () => {
    const clanA = await newClan({ name: 'Alpha', tags: ['ALPHA'] });
    await sql`UPDATE clans SET deleted_at = now() WHERE id = ${clanA}`;
    const clanB = await newClan({ name: 'Bravo', tags: ['ALPHA'] });
    const owners =
      await sql`SELECT id FROM clans WHERE ${'ALPHA'} = ANY(tags) AND deleted_at IS NULL`;
    expect(owners.map((row) => row.id)).toEqual([clanB]);
  });

  it('allows the same tag set on the same clan (self-update is not a conflict)', async () => {
    const clanA = await newClan({ name: 'Alpha', tags: ['ALPHA'] });
    await sql`UPDATE clans SET description = 'x', tags = ${['ALPHA']} WHERE id = ${clanA}`;
    const [row] = await sql`SELECT description, tags FROM clans WHERE id = ${clanA}`;
    expect(row).toMatchObject({ description: 'x', tags: ['ALPHA'] });
  });

  it('rejects adding a priority member beyond max_priority_slots', async () => {
    const clan = await newClan({ name: 'Alpha', maxPrioritySlots: 2 });
    await addMember(clan, PLAYER_IDS[0], 'leader', true);
    await addMember(clan, PLAYER_IDS[1], 'member', true);
    await expect(addMember(clan, PLAYER_IDS[2], 'member', true)).rejects.toThrow(
      /priority slots exhausted: 3 assigned exceeds limit of 2/,
    );
  });

  it('allows priority members up to max_priority_slots', async () => {
    const clan = await newClan({ name: 'Alpha', maxPrioritySlots: 3 });
    await addMember(clan, PLAYER_IDS[0], 'leader', true);
    await addMember(clan, PLAYER_IDS[1], 'member', true);
    await addMember(clan, PLAYER_IDS[2], 'member', true);
    const [count] = await sql`
      SELECT count(*)::int AS n FROM clan_members WHERE clan_id = ${clan} AND has_priority`;
    expect(count?.n).toBe(3);
  });

  it('rejects lowering max_priority_slots below the current priority count', async () => {
    const clan = await newClan({ name: 'Alpha', maxPrioritySlots: 10 });
    await addMember(clan, PLAYER_IDS[0], 'leader', true);
    await addMember(clan, PLAYER_IDS[1], 'member', true);
    await addMember(clan, PLAYER_IDS[2], 'member', true);
    await expect(sql`UPDATE clans SET max_priority_slots = 2 WHERE id = ${clan}`).rejects.toThrow(
      /cannot lower max_priority_slots to 2 .* 3 priority members are already assigned/,
    );
  });

  it('allows lowering max_priority_slots down to the current priority count', async () => {
    const clan = await newClan({ name: 'Alpha', maxPrioritySlots: 10 });
    await addMember(clan, PLAYER_IDS[0], 'leader', true);
    await addMember(clan, PLAYER_IDS[1], 'member', true);
    await sql`UPDATE clans SET max_priority_slots = 2 WHERE id = ${clan}`;
    const [row] = await sql`SELECT max_priority_slots FROM clans WHERE id = ${clan}`;
    expect(row?.max_priority_slots).toBe(2);
  });

  it('rejects a second leader in the same clan', async () => {
    const clan = await newClan({ name: 'Alpha' });
    await addMember(clan, PLAYER_IDS[0], 'leader');
    await expect(addMember(clan, PLAYER_IDS[1], 'leader')).rejects.toThrow(
      /must have exactly one leader, found 2/,
    );
  });

  it('rejects a clan that has members but no leader', async () => {
    const clan = await newClan({ name: 'Alpha' });
    await expect(addMember(clan, PLAYER_IDS[0], 'member')).rejects.toThrow(
      /must have exactly one leader, found 0/,
    );
  });

  it('allows leadership transfer within a single transaction (deferred check)', async () => {
    const clan = await newClan({ name: 'Alpha' });
    await addMember(clan, PLAYER_IDS[0], 'leader');
    await addMember(clan, PLAYER_IDS[1], 'member');
    await sql.begin(async (tx) => {
      await tx`UPDATE clan_members SET member_role = 'deputy' WHERE clan_id = ${clan} AND player_id = ${PLAYER_IDS[0]}`;
      await tx`UPDATE clan_members SET member_role = 'leader' WHERE clan_id = ${clan} AND player_id = ${PLAYER_IDS[1]}`;
    });
    const leaders = await sql`
      SELECT player_id FROM clan_members WHERE clan_id = ${clan} AND member_role = 'leader'
    `;
    expect(leaders.length).toBe(1);
    expect(leaders[0]?.player_id).toBe(PLAYER_IDS[1]);
  });

  it('enforces a unique clan name among active clans and frees it after soft-delete', async () => {
    const clanA = await newClan({ name: 'Duplicate' });
    await expect(newClan({ name: 'Duplicate' })).rejects.toThrow(/clans_name_active_key/);
    await sql`UPDATE clans SET deleted_at = now() WHERE id = ${clanA}`;
    await expect(newClan({ name: 'Duplicate' })).resolves.toBeTypeOf('string');
  });

  it('rejects a clan name longer than 32 characters', async () => {
    await expect(newClan({ name: 'x'.repeat(33) })).rejects.toThrow(/clans_name_length/);
  });

  it('cascades member deletion when a clan is hard-deleted', async () => {
    const clan = await newClan({ name: 'Alpha' });
    await addMember(clan, PLAYER_IDS[0], 'leader');
    await sql`DELETE FROM clans WHERE id = ${clan}`;
    const rows = await sql`SELECT 1 FROM clan_members WHERE player_id = ${PLAYER_IDS[0]}`;
    expect(rows.length).toBe(0);
  });
});

describeIfDb('0118 releases members stranded in disbanded clans (regression #14)', () => {
  it('deletes the roster of soft-deleted clans only, freeing those players', async () => {
    const disbanded = await newClan({ name: 'disbanded' });
    await addMember(disbanded, PLAYER_IDS[0] as string, 'leader');
    await addMember(disbanded, PLAYER_IDS[1] as string, 'member');
    await sql`UPDATE clans SET deleted_at = now() WHERE id = ${disbanded}`;
    const active = await newClan({ name: 'active' });
    await addMember(active, PLAYER_IDS[2] as string, 'leader');
    await addMember(active, PLAYER_IDS[3] as string, 'member');

    await sql.unsafe(readFileSync(RELEASE_DISBANDED_SQL, 'utf-8'));

    const remaining = await sql<{ clan_id: string; player_id: string }[]>`
      SELECT clan_id, player_id FROM clan_members ORDER BY player_id
    `;
    expect(remaining).toEqual([
      { clan_id: active, player_id: PLAYER_IDS[2] },
      { clan_id: active, player_id: PLAYER_IDS[3] },
    ]);
    await expect(addMember(active, PLAYER_IDS[0] as string, 'member')).resolves.toBeUndefined();
  });
});

describeIfDb('clan triggers under concurrent transactions (#217 B4)', () => {
  let txA: ReturnType<typeof postgres>;
  let txB: ReturnType<typeof postgres>;

  /** Lets transaction B's statement reach the server (and block on a row lock) before A commits. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

  beforeAll(() => {
    txA = postgres(DATABASE_URL ?? '', { max: 1, onnotice: () => undefined });
    txB = postgres(DATABASE_URL ?? '', { max: 1, onnotice: () => undefined });
  });

  afterAll(async () => {
    await txA?.end({ timeout: 5 });
    await txB?.end({ timeout: 5 });
  });

  it('does not let two concurrent inserts both take the last priority slot', async () => {
    const clan = await newClan({ name: 'Slots', maxPrioritySlots: 2 });
    await addMember(clan, PLAYER_IDS[0], 'leader', true);

    await txA`BEGIN`;
    await txB`BEGIN`;
    try {
      await txA`INSERT INTO clan_members (clan_id, player_id, member_role, has_priority)
        VALUES (${clan}, ${PLAYER_IDS[1]}, 'member', true)`;
      const second = txB`INSERT INTO clan_members (clan_id, player_id, member_role, has_priority)
        VALUES (${clan}, ${PLAYER_IDS[2]}, 'member', true)`.then(
        () => 'inserted',
        (err: Error) => err.message,
      );
      await settle();
      await txA`COMMIT`;
      expect(await second).toMatch(/priority slots exhausted/);
    } finally {
      await txA`ROLLBACK`.catch(() => undefined);
      await txB`ROLLBACK`.catch(() => undefined);
    }

    const [row] = await sql`
      SELECT count(*)::int AS n FROM clan_members WHERE clan_id = ${clan} AND has_priority`;
    expect(row?.n).toBe(2);
  });

  it('does not let two concurrent transactions each add a leader to an empty clan', async () => {
    const clan = await newClan({ name: 'Leaders' });

    await txA`BEGIN`;
    await txB`BEGIN`;
    try {
      await txA`INSERT INTO clan_members (clan_id, player_id, member_role)
        VALUES (${clan}, ${PLAYER_IDS[0]}, 'leader')`;
      await txA`SET CONSTRAINTS clan_members_single_leader IMMEDIATE`;
      const second = (async () => {
        await txB`INSERT INTO clan_members (clan_id, player_id, member_role)
          VALUES (${clan}, ${PLAYER_IDS[1]}, 'leader')`;
        await txB`SET CONSTRAINTS clan_members_single_leader IMMEDIATE`;
        return 'checked';
      })().catch((err: Error) => err.message);
      await settle();
      await txA`COMMIT`;
      expect(await second).toMatch(/must have exactly one leader, found 2/);
    } finally {
      await txA`ROLLBACK`.catch(() => undefined);
      await txB`ROLLBACK`.catch(() => undefined);
    }

    const [row] = await sql`
      SELECT count(*)::int AS n FROM clan_members WHERE clan_id = ${clan} AND member_role = 'leader'`;
    expect(row?.n).toBe(1);
  });
});
