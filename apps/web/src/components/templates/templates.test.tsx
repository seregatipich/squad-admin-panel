// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BulkActionsBar } from './BulkActionsBar';
import { DetailHeader } from './DetailHeader';
import { EntitySheet } from './EntitySheet';
import { ListCard, ResponsiveList } from './ResponsiveList';
import { RowActions } from './RowActions';
import { SettingRow, SettingsCard, UnsavedChangesBar } from './SettingsCard';

/** Makes `matchMedia` answer `matches` for every query. */
function stubMedia(matches: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RowActions', () => {
  const actions = [
    { label: 'Забанить…', destructive: true, onSelect: vi.fn() },
    { label: 'Профиль игрока', href: '/all-players/1' },
    { label: 'Кикнуть…', onSelect: vi.fn() },
  ];

  it('renders nothing without actions', () => {
    stubMedia(false);
    const { container } = render(
      <RowActions actions={[]} label="Действия" title="Волк" cancelLabel="Отмена" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('opens a menu with destructive items last on desktop', async () => {
    stubMedia(false);
    render(
      <RowActions actions={actions} label="Действия: Волк" title="Волк" cancelLabel="Отмена" />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Действия: Волк' }));
    });
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'Профиль игрока',
      'Кикнуть…',
      'Забанить…',
    ]);
  });

  it('opens a bottom drawer with a separate cancel on phones', async () => {
    stubMedia(true);
    const kick = vi.fn();
    render(
      <RowActions
        actions={[{ label: 'Кикнуть…', onSelect: kick }]}
        label="Действия: Волк"
        title="Волк"
        cancelLabel="Отмена"
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Действия: Волк' }));
    });
    expect(await screen.findByText('Волк')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Кикнуть…' }));
    expect(kick).toHaveBeenCalledTimes(1);
  });
});

describe('BulkActionsBar', () => {
  it('appears only while something is selected', () => {
    const onClear = vi.fn();
    const { rerender } = render(
      <BulkActionsBar
        count={0}
        countLabel="0 выбрано"
        onClear={onClear}
        clearLabel="Снять выделение"
      >
        <button type="button">Кикнуть</button>
      </BulkActionsBar>,
    );
    expect(screen.queryByRole('region')).toBeNull();
    rerender(
      <BulkActionsBar
        count={3}
        countLabel="3 выбрано"
        onClear={onClear}
        clearLabel="Снять выделение"
      >
        <button type="button">Кикнуть</button>
      </BulkActionsBar>,
    );
    expect(screen.getByRole('region', { name: '3 выбрано' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Снять выделение' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe('ListCard', () => {
  it('stretches its link over the whole card and keeps the id line above it', () => {
    render(
      <ListCard
        title="Волк"
        href="/p/a"
        subtitle={<span>76561198000010001</span>}
        actions={<button type="button">⋯</button>}
      />,
    );
    // Тап в любом месте карточки открывает игрока (§1.7), а не только по нику.
    expect(screen.getByRole('link', { name: 'Волк' })).toHaveClass(
      'after:absolute',
      'after:inset-0',
    );
    const subtitle = screen
      .getByText('76561198000010001')
      .closest('[data-slot="list-card-subtitle"]');
    expect(subtitle).toHaveClass('relative', 'z-10');
    expect(screen.getByRole('button', { name: '⋯' }).parentElement).toHaveClass('relative', 'z-10');
  });
});

describe('ResponsiveList', () => {
  const rows = [{ id: 'a', name: 'Волк' }];
  const list = () => (
    <ResponsiveList
      label="Игроки"
      table={<table aria-label="Игроки" />}
      items={rows}
      getKey={(row) => row.id}
      renderCard={(row) => <ListCard title={row.name} href={`/p/${row.id}`} meta="7656…" />}
    />
  );

  it('keeps the table from md up', () => {
    stubMedia(true);
    render(list());
    expect(screen.getByRole('table', { name: 'Игроки' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('turns rows into cards below md', () => {
    stubMedia(false);
    render(list());
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('list', { name: 'Игроки' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Волк' })).toHaveAttribute('href', '/p/a');
  });
});

describe('DetailHeader', () => {
  it('puts the identity in the heading and the back arrow only when nested', () => {
    const { rerender } = render(
      <DetailHeader title="Волк" actions={<button type="button">Кикнуть</button>} />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Волк' })).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    rerender(<DetailHeader title="Волк" backHref="/all-players" backLabel="К списку игроков" />);
    expect(screen.getByRole('link', { name: 'К списку игроков' })).toHaveAttribute(
      'href',
      '/all-players',
    );
  });
});

describe('SettingsCard', () => {
  it('labels the control from the row and keeps the long help folded', () => {
    render(
      <SettingsCard title="GeoIP" help={<p>Длинное объяснение</p>} helpLabel="Как это работает">
        <SettingRow label="Ключ лицензии" htmlFor="license-key">
          {/* biome-ignore lint/correctness/useUniqueElementIds: a single fixture in a test */}
          <input id="license-key" />
        </SettingRow>
      </SettingsCard>,
    );
    expect(screen.getByLabelText('Ключ лицензии')).toBeInTheDocument();
    expect(screen.getByText('Как это работает').closest('details')).not.toHaveAttribute('open');
  });

  it('shows the unsaved-changes bar only for a dirty form', () => {
    const onSave = vi.fn();
    const props = {
      message: 'Есть несохранённые изменения',
      cancelLabel: 'Отмена',
      saveLabel: 'Сохранить',
      onCancel: vi.fn(),
      onSave,
    };
    const { rerender } = render(<UnsavedChangesBar dirty={false} {...props} />);
    expect(screen.queryByText('Есть несохранённые изменения')).toBeNull();
    rerender(<UnsavedChangesBar dirty {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe('EntitySheet', () => {
  it('submits the form from the primary button and closes from «Отмена»', async () => {
    stubMedia(false);
    const onSubmit = vi.fn();
    const onOpenChange = vi.fn();
    await act(async () => {
      render(
        <EntitySheet
          open
          onOpenChange={onOpenChange}
          title="Новое правило"
          submitLabel="Создать правило"
          cancelLabel="Отмена"
          onSubmit={onSubmit}
        >
          <input aria-label="Название" />
        </EntitySheet>,
      );
    });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Создать правило' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
