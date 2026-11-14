import { describe, expect, it } from 'vitest';
import {
  describeTemplateAudience,
  type MessageTemplate,
  pickableTemplates,
  resolvableTemplates,
  substituteTokens,
  toSingleLine,
} from './messageTemplates';

function makeTemplate(overrides: Partial<MessageTemplate>): MessageTemplate {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    title: overrides.title ?? 'Title',
    body: overrides.body ?? 'body',
    category: overrides.category ?? 'warn',
    locale: overrides.locale ?? 'en',
    sort_order: overrides.sort_order ?? 0,
    is_enabled: overrides.is_enabled ?? true,
    created_by: overrides.created_by ?? null,
    created_at: overrides.created_at ?? '2026-01-01T00:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-01-01T00:00:00.000Z',
  };
}

describe('describeTemplateAudience', () => {
  it('says nothing about an empty text', () => {
    expect(describeTemplateAudience('')).toBeNull();
    expect(describeTemplateAudience('  \n ')).toBeNull();
  });

  it('marks a {player} text as addressed to one player', () => {
    expect(describeTemplateAudience('{player}, stop on {server}')).toBe(
      'Есть {player}: шаблон для одного игрока, в объявлении всем он не предлагается.',
    );
  });

  it('marks a text without {player} as fit for the announcement to everyone', () => {
    expect(describeTemplateAudience('Welcome to {server}')).toBe(
      'Нет {player}: шаблон подойдёт и для объявления всем.',
    );
  });
});

describe('resolvableTemplates', () => {
  const plain = makeTemplate({ id: 'plain', body: 'No tokens here' });
  const needsPlayer = makeTemplate({ id: 'player', body: '{player}, stop' });
  const needsServer = makeTemplate({ id: 'server', body: 'Welcome to {server}' });
  const needsBoth = makeTemplate({ id: 'both', body: '{player}, welcome to {server}' });
  const all = [plain, needsPlayer, needsServer, needsBoth];
  const ids = (templates: MessageTemplate[]) => templates.map((template) => template.id);

  it('keeps every template when the context can resolve both tokens', () => {
    expect(ids(resolvableTemplates(all, { player: 'Alpha', server: 'One' }))).toEqual([
      'plain',
      'player',
      'server',
      'both',
    ]);
  });

  it('drops {player} templates without a player', () => {
    expect(ids(resolvableTemplates(all, { server: 'One' }))).toEqual(['plain', 'server']);
  });

  it('drops {server} templates without a server name', () => {
    expect(ids(resolvableTemplates(all, { player: 'Alpha' }))).toEqual(['plain', 'player']);
  });

  it('keeps only token-free templates for an empty context', () => {
    expect(ids(resolvableTemplates(all, {}))).toEqual(['plain']);
  });
});

describe('substituteTokens (acceptance #1)', () => {
  it('substitutes {player} with the nickname in the preview', () => {
    expect(substituteTokens('{player}, release the vehicle.', { player: 'BravoSix' })).toBe(
      'BravoSix, release the vehicle.',
    );
  });

  it('substitutes every occurrence of {player} and {server}', () => {
    const out = substituteTokens('{player} on {server}: {player}, welcome to {server}.', {
      player: 'Nick',
      server: 'Squad #1',
    });
    expect(out).toBe('Nick on Squad #1: Nick, welcome to Squad #1.');
  });

  it('leaves a token literal when no value is supplied', () => {
    expect(substituteTokens('{player} on {server}', { player: 'Nick' })).toBe('Nick on {server}');
  });
});

describe('substituteTokens replacement patterns', () => {
  it.each(["x$'y", 'x$&y', 'x$`y', 'x$1y', 'x$$y'])(
    'inserts the player name %s literally',
    (player) => {
      expect(substituteTokens('Привет, {player}! Правила.', { player })).toBe(
        `Привет, ${player}! Правила.`,
      );
    },
  );

  it('inserts the server name literally', () => {
    expect(substituteTokens('{server}', { server: "a$'b" })).toBe("a$'b");
  });

  it.each([
    [
      'a nickname spelling the server token',
      '{player}, rules of {server}',
      { player: 'x{server}x', server: 'S' },
      'x{server}x, rules of S',
    ],
    [
      'a server name spelling the player token',
      '{server}: {player}',
      { player: 'P', server: '{player}' },
      '{player}: P',
    ],
    ['a nickname spelling its own token', '{player}', { player: '{player}' }, '{player}'],
  ])('does not expand a token written inside a value: %s', (_case, body, context, expected) => {
    expect(substituteTokens(body, context)).toBe(expected);
  });
});

describe('pickableTemplates (acceptance #3)', () => {
  it('omits disabled templates from the picker', () => {
    const enabled = makeTemplate({ title: 'Enabled', is_enabled: true });
    const disabled = makeTemplate({ title: 'Disabled', is_enabled: false });
    const result = pickableTemplates([enabled, disabled]);
    expect(result).toHaveLength(1);
    expect(result[0]?.title).toBe('Enabled');
  });

  it('orders pickable templates by sort_order then title', () => {
    const third = makeTemplate({ title: 'C', sort_order: 20 });
    const first = makeTemplate({ title: 'A', sort_order: 10 });
    const second = makeTemplate({ title: 'B', sort_order: 10 });
    const result = pickableTemplates([third, second, first]);
    expect(result.map((t) => t.title)).toEqual(['A', 'B', 'C']);
  });
});

describe('toSingleLine', () => {
  it('turns line breaks and their surrounding spaces into one space', () => {
    expect(toSingleLine('Строка 1\nСтрока 2\r\n  Строка 3')).toBe('Строка 1 Строка 2 Строка 3');
  });

  it('removes NUL, which the RCON worker also rejects', () => {
    expect(toSingleLine('a\0b')).toBe('a b');
  });

  it('leaves single-line text untouched', () => {
    expect(toSingleLine('Всем привет ')).toBe('Всем привет ');
  });
});
