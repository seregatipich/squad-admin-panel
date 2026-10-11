// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/economy'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import type { EconomySettings, VipTier } from './helpers';
import EconomySettingsPage from './page';

/** Подтвердить удаление тира в диалоге, который открыла кнопка-корзина. */
async function confirmTierDeletion() {
  const dialog = await screen.findByRole('dialog', { name: 'Удалить VIP-тир' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить тир' }));
}

/** Отказаться от удаления тира: «Отмена» подвала, а не крестик окна. */
async function declineTierDeletion() {
  const dialog = await screen.findByRole('dialog', { name: 'Удалить VIP-тир' });
  const cancels = within(dialog).getAllByRole('button', { name: 'Отмена' });
  fireEvent.click(cancels[cancels.length - 1] as HTMLElement);
}

function makeSettings(): EconomySettings {
  return {
    k_online: 1,
    k_boost: 2,
    k_seed: 3,
    seed_threshold: 40,
    economy_enabled: false,
    privilege_costs: {},
    seed_reward_threshold_hours_per_month: 0,
    seed_reward_role_id: null,
    vip_expiry_windows_days: [7, 3, 1],
    vip_expiry_warn_in_game: true,
    updated_at: null,
    updated_by_player_id: null,
  };
}

function makeTier(overrides: Partial<VipTier> = {}): VipTier {
  return {
    id: overrides.id ?? 'tier-1',
    name: overrides.name ?? 'VIP Bronze',
    role_id: overrides.role_id ?? 'role-1',
    description: 'description' in overrides ? (overrides.description ?? null) : null,
    default_days: 'default_days' in overrides ? (overrides.default_days ?? null) : 30,
    price_bonuses: 'price_bonuses' in overrides ? (overrides.price_bonuses ?? null) : null,
    sort_order: overrides.sort_order ?? 0,
    is_active: overrides.is_active ?? true,
    created_at: overrides.created_at ?? '2026-07-01T00:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-07-01T00:00:00.000Z',
  };
}

/**
 * Mock fetch serving the economy page's data endpoints and recording tier
 * mutations (POST/PUT/DELETE /api/v1/vip-tiers). `tierMutationError` makes
 * every tier mutation fail with the given response (or a thrown network
 * error), `economyPutError` does the same for PUT /api/v1/settings/economy.
 */
function stubFetch(opts: {
  tiers?: VipTier[];
  roles?: Array<{ id: string; name: string; panel_access: boolean; is_system_role: boolean }>;
  permissions?: string[];
  canManageEconomy?: boolean;
  settingsStatus?: number;
  meStatus?: number;
  refreshNetworkError?: boolean;
  /** Overrides the JSON body of the matching GET endpoint (malformed-response tests). */
  settingsBody?: unknown;
  rolesBody?: unknown;
  tiersBody?: unknown;
  onPost?: (body: Record<string, unknown>) => void;
  onPut?: (url: string, body: Record<string, unknown>) => void;
  onDelete?: (url: string) => void;
  tierMutationError?: { status: number; body: Record<string, unknown> } | 'network';
  economyPutError?: { status: number; body: Record<string, unknown> };
}) {
  const perms = opts.permissions ?? ['role:edit'];
  const tierMutationFailure = (): Response | null => {
    if (opts.tierMutationError === 'network') throw new Error('offline');
    if (opts.tierMutationError) {
      return new Response(JSON.stringify(opts.tierMutationError.body), {
        status: opts.tierMutationError.status,
      });
    }
    return null;
  };
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.endsWith('/api/v1/settings/economy') && method === 'GET') {
      if (opts.refreshNetworkError) return Promise.reject(new Error('offline'));
      return Promise.resolve(
        new Response(JSON.stringify(opts.settingsBody ?? makeSettings()), {
          status: opts.settingsStatus ?? 200,
        }),
      );
    }
    if (url.endsWith('/api/v1/settings/economy') && method === 'PUT') {
      if (opts.economyPutError) {
        return Promise.resolve(
          new Response(JSON.stringify(opts.economyPutError.body), {
            status: opts.economyPutError.status,
          }),
        );
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(
        new Response(
          JSON.stringify({ ...makeSettings(), ...body, updated_at: '2026-07-05T00:00:00.000Z' }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/me')) {
      if (opts.meStatus && opts.meStatus !== 200) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'forbidden' }), {
            status: opts.meStatus,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            can_manage_economy: opts.canManageEconomy ?? true,
            permissions: perms,
          }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/roles') && method === 'GET') {
      return Promise.resolve(
        new Response(
          JSON.stringify(
            opts.rolesBody ??
              opts.roles ?? [
                { id: 'role-1', name: 'VIP Role', panel_access: false, is_system_role: false },
                { id: 'role-2', name: 'Premium Role', panel_access: false, is_system_role: false },
              ],
          ),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/vip-tiers') && method === 'GET') {
      return Promise.resolve(
        new Response(JSON.stringify(opts.tiersBody ?? { rows: opts.tiers ?? [] }), { status: 200 }),
      );
    }
    if (url.endsWith('/api/v1/vip-tiers') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      opts.onPost?.(body);
      const failure = tierMutationFailure();
      if (failure) return Promise.resolve(failure);
      return Promise.resolve(
        new Response(
          JSON.stringify(
            makeTier({ id: 'tier-new', name: String(body.name), role_id: String(body.role_id) }),
          ),
          { status: 201 },
        ),
      );
    }
    if (url.includes('/api/v1/vip-tiers/') && method === 'PUT') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      opts.onPut?.(url, body);
      const failure = tierMutationFailure();
      if (failure) return Promise.resolve(failure);
      return Promise.resolve(
        new Response(JSON.stringify(makeTier({ name: String(body.name) })), { status: 200 }),
      );
    }
    if (url.includes('/api/v1/vip-tiers/') && method === 'DELETE') {
      opts.onDelete?.(url);
      const failure = tierMutationFailure();
      if (failure) return Promise.resolve(failure);
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('EconomySettingsPage — VIP tiers section (VIPSUB-3)', () => {
  it('renders VIP tiers section with tiers from the API', async () => {
    stubFetch({
      tiers: [
        makeTier({ id: 'tier-1', name: 'VIP Bronze', default_days: 30 }),
        makeTier({ id: 'tier-2', name: 'VIP Gold', role_id: 'role-2', default_days: null }),
      ],
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);
    expect(scope.getByText('VIP Bronze')).toBeInTheDocument();
    expect(scope.getByText('VIP Gold')).toBeInTheDocument();
    // The role_id column resolves role names from /api/v1/roles.
    expect(scope.getByText('VIP Role')).toBeInTheDocument();
    expect(scope.getByText('Premium Role')).toBeInTheDocument();
    // default_days renders via formatTierDuration.
    expect(scope.getByText('30 дн.')).toBeInTheDocument();
    expect(scope.getByText('бессрочно')).toBeInTheDocument();
  });

  it('disables roles with panel access or that are system roles in the tier role select (#690)', async () => {
    stubFetch({
      tiers: [],
      roles: [
        { id: 'role-1', name: 'VIP Role', panel_access: false, is_system_role: false },
        { id: 'role-2', name: 'Panel Role', panel_access: true, is_system_role: false },
        { id: 'role-3', name: 'Owner', panel_access: false, is_system_role: true },
      ],
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /добавить тир/i }));

    const select = within(section).getByLabelText('Роль') as HTMLSelectElement;
    const options = Array.from(select.options);
    expect(options.find((o) => o.value === 'role-1')?.disabled).toBe(false);
    expect(options.find((o) => o.value === 'role-2')?.disabled).toBe(true);
    expect(options.find((o) => o.value === 'role-3')?.disabled).toBe(true);
  });

  it('hides VIP tiers section without role:edit permission', async () => {
    stubFetch({ tiers: [makeTier()], permissions: [] });
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });
    expect(screen.queryByRole('region', { name: 'VIP-тиры' })).not.toBeInTheDocument();
    expect(screen.queryByText('VIP Bronze')).not.toBeInTheDocument();
  });

  it('creates a tier via POST /api/v1/vip-tiers', async () => {
    const posted: Record<string, unknown>[] = [];
    stubFetch({ tiers: [], onPost: (b) => posted.push(b) });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Silver' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-2' } });
    fireEvent.change(scope.getByLabelText('Срок по умолчанию (дней)'), {
      target: { value: '90' },
    });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      name: 'VIP Silver',
      role_id: 'role-2',
      default_days: 90,
      is_active: true,
    });
  });

  it('delete asks for confirmation in a dialog and only then calls DELETE', async () => {
    const deleted: string[] = [];
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      onDelete: (u) => deleted.push(u),
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));

    // Пока диалог не подтверждён, запроса на удаление нет.
    const dialog = await screen.findByRole('dialog', { name: 'Удалить VIP-тир' });
    expect(dialog).toHaveTextContent('VIP Bronze');
    expect(deleted).toHaveLength(0);

    await confirmTierDeletion();
    await waitFor(() => expect(deleted).toHaveLength(1));
    expect(deleted[0]).toContain('/api/v1/vip-tiers/tier-1');
  });

  it('renders inactive badge, description, and raw role_id for an unknown role', async () => {
    stubFetch({
      tiers: [
        makeTier({
          id: 'tier-1',
          name: 'VIP Bronze',
          description: 'Бронзовый пакет',
          is_active: false,
        }),
        makeTier({ id: 'tier-2', name: 'VIP Gold', role_id: 'role-missing' }),
      ],
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);
    expect(scope.getByText('Скрыт')).toBeInTheDocument();
    expect(scope.getByText('Активен')).toBeInTheDocument();
    expect(scope.getByText('Бронзовый пакет')).toBeInTheDocument();
    // role_id column falls back to the raw id when /api/v1/roles has no match.
    expect(scope.getByText('role-missing')).toBeInTheDocument();
  });

  it('edits a tier via PUT /api/v1/vip-tiers/:id', async () => {
    const puts: Array<{ url: string; body: Record<string, unknown> }> = [];
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze', default_days: null, is_active: false })],
      onPut: (url, body) => puts.push({ url, body }),
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: 'Редактировать' }));
    expect(scope.getByText('Редактирование тира')).toBeInTheDocument();
    expect(scope.getByLabelText('Название')).toHaveValue('VIP Bronze');
    expect(scope.getByLabelText('Срок по умолчанию (дней)')).toHaveValue(null);
    expect(scope.getByLabelText('Тир активен')).not.toBeChecked();
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Platinum' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.url).toContain('/api/v1/vip-tiers/tier-1');
    expect(puts[0]!.body).toMatchObject({
      name: 'VIP Platinum',
      role_id: 'role-1',
      default_days: null,
      is_active: false,
    });
    // The form closes after a successful save.
    await waitFor(() => expect(scope.queryByText('Редактирование тира')).not.toBeInTheDocument());
  });

  it('cancel closes the tier form without any mutation', async () => {
    const fetchMock = stubFetch({ tiers: [] });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);
    expect(scope.getByText('Тиров пока нет')).toBeInTheDocument();

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    expect(scope.getByText('Новый тир')).toBeInTheDocument();
    fireEvent.click(scope.getByRole('button', { name: 'Отмена' }));

    expect(scope.queryByText('Новый тир')).not.toBeInTheDocument();
    expect(scope.getByRole('button', { name: /добавить тир/i })).toBeInTheDocument();
    const mutations = fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET');
    expect(mutations).toHaveLength(0);
  });

  it('shows validation errors for an invalid tier form without calling the API', async () => {
    const fetchMock = stubFetch({ tiers: [] });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Описание'), {
      target: { value: 'x'.repeat(1025) },
    });
    fireEvent.change(scope.getByLabelText('Срок по умолчанию (дней)'), { target: { value: '0' } });
    fireEvent.change(scope.getByLabelText('Порядок сортировки'), { target: { value: '-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    expect(await scope.findByText('Исправьте выделенные поля.')).toBeInTheDocument();
    expect(scope.getByText('Введите название от 1 до 64 символов.')).toBeInTheDocument();
    expect(scope.getByText('Выберите роль.')).toBeInTheDocument();
    expect(scope.getByText('Описание не длиннее 1024 символов.')).toBeInTheDocument();
    expect(
      scope.getByText('Введите целое число от 1 до 3650 или оставьте поле пустым.'),
    ).toBeInTheDocument();
    expect(scope.getByText('Введите целое число от 0 до 100000.')).toBeInTheDocument();
    const mutations = fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET');
    expect(mutations).toHaveLength(0);
  });

  it('maps vip_tier_name_taken to a friendly message and keeps the form open', async () => {
    stubFetch({
      tiers: [],
      tierMutationError: { status: 409, body: { error: 'vip_tier_name_taken' } },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    expect(
      await scope.findByText('Ошибка сохранения тира: Тир с таким названием уже существует.'),
    ).toBeInTheDocument();
    expect(scope.getByText('Новый тир')).toBeInTheDocument();
  });

  it('maps role_grants_panel_access to a friendly message', async () => {
    stubFetch({
      tiers: [],
      tierMutationError: { status: 403, body: { error: 'role_grants_panel_access' } },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    expect(
      await scope.findByText(
        'Ошибка сохранения тира: Тир нельзя привязать к системной роли или роли с доступом к панели.',
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [400, 'price_requires_days', 'Цена требует срок по умолчанию: укажите срок или очистите цену.'],
    [400, 'role_not_found', 'Выбранная роль не найдена.'],
    [404, 'vip_tier_not_found', 'Тир не найден — возможно, его уже удалили.'],
    [403, 'forbidden', 'Недостаточно прав для этого действия.'],
  ])(
    'translates the %i %s code returned by the vip-tiers endpoints (#692)',
    async (status, code, text) => {
      stubFetch({
        tiers: [],
        tierMutationError: { status, body: { error: code } },
      });
      render(<EconomySettingsPage />);
      const section = await screen.findByRole('region', { name: 'VIP-тиры' });
      const scope = within(section);

      fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
      fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
      fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
      fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

      expect(await scope.findByText(`Ошибка сохранения тира: ${text}`)).toBeInTheDocument();
    },
  );

  it('falls back to a Russian HTTP status text for unknown tier save errors', async () => {
    stubFetch({
      tiers: [],
      tierMutationError: { status: 400, body: { error: 'weird_code' } },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    expect(
      await scope.findByText('Ошибка сохранения тира: Сервер вернул ошибку (код 400).'),
    ).toBeInTheDocument();
  });

  it('shows a network error when the tier save request fails', async () => {
    stubFetch({ tiers: [], tierMutationError: 'network' });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const scope = within(section);

    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    expect(
      await scope.findByText(
        'Ошибка сети: Не удалось связаться с сервером. Проверьте подключение.',
      ),
    ).toBeInTheDocument();
  });

  it('maps vip_tier_has_active_assignments on delete', async () => {
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      tierMutationError: { status: 409, body: { error: 'vip_tier_has_active_assignments' } },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));
    await confirmTierDeletion();

    expect(
      await within(section).findByText(
        'Ошибка удаления тира: Нельзя удалить тир: у него есть активные назначения.',
      ),
    ).toBeInTheDocument();
  });

  it('maps vip_tier_has_subscriptions on delete (#365)', async () => {
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      tierMutationError: { status: 409, body: { error: 'vip_tier_has_subscriptions' } },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));
    await confirmTierDeletion();

    expect(
      await within(section).findByText(
        'Ошибка удаления тира: Нельзя удалить тир: на него оформлялись подписки. Отключите тир вместо удаления.',
      ),
    ).toBeInTheDocument();
  });

  it('shows a network error when the tier delete request fails (#689)', async () => {
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      tierMutationError: 'network',
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));
    await confirmTierDeletion();

    expect(
      await within(section).findByText(
        'Ошибка сети: Не удалось связаться с сервером. Проверьте подключение.',
      ),
    ).toBeInTheDocument();
  });

  it('keeps unsaved economy form edits after a tier is saved (#688)', async () => {
    stubFetch({ tiers: [] });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    const toggle = screen.getByLabelText('Экономика включена');
    fireEvent.click(toggle);
    expect(screen.getByText('Начисления активны')).toBeInTheDocument();

    const scope = within(section);
    fireEvent.click(scope.getByRole('button', { name: /добавить тир/i }));
    fireEvent.change(scope.getByLabelText('Название'), { target: { value: 'VIP Bronze' } });
    fireEvent.change(scope.getByLabelText('Роль'), { target: { value: 'role-1' } });
    fireEvent.click(scope.getByRole('button', { name: /сохранить тир/i }));

    await waitFor(() => expect(scope.queryByLabelText('Название')).not.toBeInTheDocument());
    expect(screen.getByText('Начисления активны')).toBeInTheDocument();
  });

  it('shows the HTTP status when a delete error has no code', async () => {
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      tierMutationError: { status: 500, body: {} },
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));
    await confirmTierDeletion();

    expect(
      await within(section).findByText('Ошибка удаления тира: Сервер вернул ошибку (код 500).'),
    ).toBeInTheDocument();
  });

  it('does not delete when the confirmation dialog is dismissed', async () => {
    const deleted: string[] = [];
    stubFetch({
      tiers: [makeTier({ id: 'tier-1', name: 'VIP Bronze' })],
      onDelete: (u) => deleted.push(u),
    });
    render(<EconomySettingsPage />);
    const section = await screen.findByRole('region', { name: 'VIP-тиры' });
    fireEvent.click(within(section).getByRole('button', { name: /удалить тир «VIP Bronze»/i }));
    await declineTierDeletion();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(deleted).toHaveLength(0);
  });
});

describe('EconomySettingsPage — economy settings form', () => {
  it('reports the failure and keeps the skeleton when settings fail to load', async () => {
    const fetchMock = stubFetch({ settingsStatus: 500 });
    render(<EconomySettingsPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(await screen.findByText('Не удалось загрузить настройки: 500')).toBeInTheDocument();
    expect(screen.getByText('Загрузка настроек экономики')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
  });

  it('shows a network-error banner with a retry action instead of failing silently', async () => {
    stubFetch({ refreshNetworkError: true });
    render(<EconomySettingsPage />);
    expect(
      await screen.findByText(
        /Ошибка сети: Не удалось связаться с сервером. Проверьте подключение./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('surfaces a failed /api/v1/me response instead of hanging on the skeleton', async () => {
    stubFetch({ meStatus: 500 });
    render(<EconomySettingsPage />);
    expect(
      await screen.findByText('Не удалось загрузить данные пользователя: 500'),
    ).toBeInTheDocument();
  });

  it('shows an error instead of crashing when settings come back in an unexpected shape (#691)', async () => {
    stubFetch({ settingsBody: { k_online: 1 } });
    render(<EconomySettingsPage />);
    expect(
      await screen.findByText('Сервер вернул настройки экономики в неожиданном формате.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
  });

  it('shows an error instead of crashing when /roles is not an array (#691)', async () => {
    stubFetch({ rolesBody: { rows: [] } });
    render(<EconomySettingsPage />);
    expect(
      await screen.findByText('Сервер вернул список ролей в неожиданном формате.'),
    ).toBeInTheDocument();
  });

  it('shows an error when the tier list is not wrapped in rows (#691)', async () => {
    stubFetch({ tiersBody: [] });
    render(<EconomySettingsPage />);
    expect(
      await screen.findByText('Сервер вернул список VIP-тиров в неожиданном формате.'),
    ).toBeInTheDocument();
  });

  it('shows read-only notice and no save button without manage permission', async () => {
    stubFetch({ canManageEconomy: false });
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });
    expect(screen.getByText(/для изменения настроек нужно право/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Экономика включена')).toBeDisabled();
  });

  it('saves economy settings and shows a success notice', async () => {
    stubFetch({});
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });
    expect(screen.getByText('Начисления выключены')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Экономика включена'));
    expect(screen.getByText('Начисления активны')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Настройки экономики сохранены.')).toBeInTheDocument();
    // The PUT response round-trips into the form: the toggle stays on.
    expect(screen.getByText('Начисления активны')).toBeInTheDocument();
  });

  it('shows field errors when the economy form is invalid', async () => {
    stubFetch({});
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });

    fireEvent.change(screen.getByLabelText(/Коэффициент онлайна/), { target: { value: 'abc' } });
    fireEvent.change(screen.getByLabelText(/Порог сида/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Исправьте выделенные поля.')).toBeInTheDocument();
    expect(screen.getByText('Введите число от 0 до 1000.')).toBeInTheDocument();
    expect(screen.getByText('Введите целое число от 0 до 100.')).toBeInTheDocument();
  });

  it('surfaces a server error when saving economy settings fails', async () => {
    stubFetch({ economyPutError: { status: 500, body: { error: 'boom' } } });
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByText('Ошибка сохранения: Сервер вернул ошибку (код 500).'),
    ).toBeInTheDocument();
  });

  it('maps a known economy save error code to Russian text', async () => {
    stubFetch({
      economyPutError: { status: 400, body: { error: 'seed_reward_threshold_required' } },
    });
    render(<EconomySettingsPage />);
    await screen.findByRole('heading', { name: 'Экономика организации' });

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(
      await screen.findByText('Ошибка сохранения: Для награды за сиды укажите порог.'),
    ).toBeInTheDocument();
  });
});
