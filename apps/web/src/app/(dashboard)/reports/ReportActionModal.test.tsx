// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReportActionType } from './helpers';
import { ReportActionModal } from './ReportActionModal';
import type { ReportActionModalState } from './report-card-hooks';

afterEach(cleanup);

function modalState(overrides: Partial<ReportActionModalState> = {}): ReportActionModalState {
  return {
    type: 'warn' as ReportActionType,
    reason: 'Читы',
    setReason: vi.fn(),
    banLength: '0',
    setBanLength: vi.fn(),
    busy: false,
    error: null,
    banAltWarning: null,
    banAltWarningLoading: false,
    banAltWarningError: null,
    selectedAltIds: [],
    open: vi.fn(),
    close: vi.fn(),
    toggleAlt: vi.fn(),
    submit: vi.fn(),
    ...overrides,
  };
}

describe('ReportActionModal', () => {
  it('renders nothing while no action is chosen', () => {
    const { container } = render(
      <ReportActionModal reportId="r1" modal={modalState({ type: null })} />,
    );

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('titles the dialog and the confirm button after the action', () => {
    render(<ReportActionModal reportId="r1" modal={modalState({ type: 'kick' })} />);

    expect(screen.getByRole('dialog', { name: 'Кикнуть' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Кикнуть' })).toBeInTheDocument();
  });

  it('edits the reason and submits', () => {
    const modal = modalState();
    render(<ReportActionModal reportId="r1" modal={modal} />);

    fireEvent.change(screen.getByLabelText('Причина'), { target: { value: 'Новая причина' } });
    fireEvent.click(screen.getByRole('button', { name: 'Предупредить' }));

    expect(modal.setReason).toHaveBeenCalledWith('Новая причина');
    expect(modal.submit).toHaveBeenCalledTimes(1);
  });

  it('limits the reason length', () => {
    render(<ReportActionModal reportId="r1" modal={modalState()} />);

    expect(screen.getByLabelText('Причина')).toHaveAttribute('maxlength', '300');
  });

  it('closes from the cancel button', () => {
    const modal = modalState();
    render(<ReportActionModal reportId="r1" modal={modal} />);

    fireEvent.click(screen.getByText('Отмена'));

    expect(modal.close).toHaveBeenCalledTimes(1);
  });

  it('shows the ban length and the alt warning only for a ban', () => {
    const { rerender } = render(<ReportActionModal reportId="r1" modal={modalState()} />);
    expect(screen.queryByLabelText('Срок бана')).not.toBeInTheDocument();

    const modal = modalState({ type: 'ban', banAltWarningError: 'HTTP 500' });
    rerender(<ReportActionModal reportId="r1" modal={modal} />);

    fireEvent.change(screen.getByLabelText('Срок бана'), { target: { value: '3d' } });
    expect(modal.setBanLength).toHaveBeenCalledWith('3d');
    expect(screen.getByText(/Проверка альтов недоступна \(HTTP 500\)/)).toBeInTheDocument();
  });

  it('shows the failure the action ended with', () => {
    render(<ReportActionModal reportId="r1" modal={modalState({ error: 'Укажите причину.' })} />);

    expect(screen.getByText('Действие не выполнено')).toBeInTheDocument();
    expect(screen.getByText('Укажите причину.')).toBeInTheDocument();
  });

  it('disables cancel while the action runs', () => {
    render(<ReportActionModal reportId="r1" modal={modalState({ busy: true })} />);

    expect(screen.getByText('Отмена')).toBeDisabled();
  });
});
