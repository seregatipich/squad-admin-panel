// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BanAltWarningBlock } from './BanAltWarningBlock';
import type { BanAltWarning } from './report-types';

afterEach(cleanup);

const alt = {
  player_id: 'alt-1',
  name: 'Запасной',
  link_type: 'same_ip',
  online: true,
  has_active_ban: true,
};

function warning(overrides: Partial<BanAltWarning>): BanAltWarning {
  return {
    can_view_ips: true,
    confirmed_count: 1,
    candidate_count: 0,
    confirmed: [alt],
    candidates: [],
    ...overrides,
  };
}

function renderBlock(props: Partial<Parameters<typeof BanAltWarningBlock>[0]>) {
  return render(
    <BanAltWarningBlock
      warning={null}
      loading={false}
      error={null}
      selectedAltIds={[]}
      onToggleAlt={vi.fn()}
      {...props}
    />,
  );
}

describe('BanAltWarningBlock', () => {
  it('shows a placeholder while the alt check runs', () => {
    renderBlock({ loading: true });

    expect(screen.getByText('Проверка связанных аккаунтов')).toBeInTheDocument();
  });

  it('does not block the ban when the check fails', () => {
    renderBlock({ error: 'HTTP 500' });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Проверка альтов недоступна (HTTP 500). Бан можно продолжить.',
    );
  });

  it('renders nothing without a warning', () => {
    const { container } = renderBlock({});

    expect(container).toBeEmptyDOMElement();
  });

  it('only counts confirmed links for a viewer who cannot see IPs', () => {
    renderBlock({ warning: warning({ can_view_ips: false, confirmed_count: 2 }) });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'У игрока есть 2 подтверждённых связанных аккаунтов.',
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('stays silent for a viewer who cannot see IPs when nothing is confirmed', () => {
    const { container } = renderBlock({
      warning: warning({ can_view_ips: false, confirmed_count: 0 }),
    });

    expect(container).toBeEmptyDOMElement();
  });

  it('stays silent when there are neither confirmed links nor candidates', () => {
    const { container } = renderBlock({
      warning: warning({ confirmed: [], confirmed_count: 0 }),
    });

    expect(container).toBeEmptyDOMElement();
  });

  it('lists confirmed alts as checkboxes with their status badges', () => {
    const onToggleAlt = vi.fn();
    renderBlock({
      warning: warning({}),
      selectedAltIds: ['alt-1'],
      onToggleAlt,
    });

    const checkbox = screen.getByRole('checkbox', { name: /Запасной/ });
    expect(checkbox).toBeChecked();
    expect(screen.getByText('онлайн')).toBeInTheDocument();
    expect(screen.getByText('активный бан')).toBeInTheDocument();
    expect(screen.getByText('(same_ip)')).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(onToggleAlt).toHaveBeenCalledWith('alt-1');
  });

  it('labels a link without a type as alt', () => {
    const { link_type: _omitted, ...untyped } = alt;
    renderBlock({ warning: warning({ confirmed: [untyped] }) });

    expect(screen.getByText('(alt)')).toBeInTheDocument();
  });

  it('lists candidates as plain text, not selectable', () => {
    renderBlock({
      warning: warning({
        confirmed: [],
        confirmed_count: 0,
        candidates: [{ ...alt, player_id: 'cand-1', name: 'Подозреваемый', online: false }],
        candidate_count: 1,
      }),
    });

    expect(screen.getByText('Подозреваемый')).toBeInTheDocument();
    expect(screen.getByText('(уверенность: высокая)')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByText('онлайн')).not.toBeInTheDocument();
  });
});
