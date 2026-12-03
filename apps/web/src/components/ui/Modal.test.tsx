// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

/**
 * Закрытый `<dialog>` может не иметь доступной роли, поэтому в тестах, которые
 * проверяют именно закрытое состояние, элемент берётся по тегу.
 */
function dialogIn(container: HTMLElement): HTMLDialogElement {
  const element = container.querySelector('dialog');
  if (!element) throw new Error('Modal не отрисовал <dialog>');
  return element;
}

type Props = ComponentProps<typeof Modal>;

function modalWith(props: Partial<Props> & { onClose: () => void }) {
  const { children, ...rest } = props;
  return (
    <Modal open title="Перезапуск сервера" closeLabel="Закрыть" {...rest}>
      {children ?? <p>Сессия будет прервана.</p>}
    </Modal>
  );
}

function renderModal(props: Partial<Props> = {}) {
  const onClose = props.onClose ?? vi.fn();
  const view = render(modalWith({ ...props, onClose }));
  return { ...view, onClose };
}

afterEach(cleanup);

describe('Modal', () => {
  it('opens the native dialog and names it by its heading', () => {
    renderModal({ description: 'Игроки будут отключены.' });

    const modal = screen.getByRole('dialog', { name: 'Перезапуск сервера' });
    expect(modal).toHaveAttribute('open');
    expect(modal).toHaveAccessibleDescription('Игроки будут отключены.');
    expect(screen.getByText('Сессия будет прервана.')).toBeInTheDocument();
  });

  it('carries the classes that keep the window centred', () => {
    // Регрессия: без этих классов окно появлялось в левом верхнем углу (сброс Tailwind обнуляет
    // поля). jsdom не считает раскладку, поэтому проверяется контракт классов.
    renderModal();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('m-auto');
    expect(dialog.className).toContain('h-fit');
  });

  it('expands mobileFullscreen center modals to the viewport on small screens', () => {
    renderModal({ mobileFullscreen: true });
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('max-sm:h-dvh');
    expect(dialog.className).toContain('max-sm:max-w-none');
    expect(dialog.className).toContain('max-sm:rounded-none');
    // Тело формы прокручивается и на телефоне (ревью П5 B1): без `overflow-hidden`.
    expect(dialog.querySelector('.max-sm\\:overflow-hidden')).toBeNull();
  });

  it("keeps a non-scrolling flex body for mobileFullscreen='fill'", () => {
    renderModal({ mobileFullscreen: 'fill' });
    const dialog = screen.getByRole('dialog');
    const body = dialog.querySelector('.max-sm\\:flex.max-sm\\:flex-col.max-sm\\:overflow-hidden');
    expect(body).not.toBeNull();
  });

  it('positions position="end" as a right-edge full-height drawer', () => {
    // Контракт классов карточки-доки: панель прижата к правому краю на всю
    // высоту; data-position — якорь keyframes выезда в globals.css.
    renderModal({ position: 'end' });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('data-position', 'end');
    expect(dialog.className).toContain('ml-auto');
    expect(dialog.className).toContain('h-dvh');
    expect(dialog.className).toContain('border-l');
  });

  it('never forces a display on a closed dialog', () => {
    // Регрессия: безусловный `flex` перебивал `display: none` закрытого `<dialog>`, и окна рисовались в потоке страницы.
    renderModal({ open: false });
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(dialog).not.toHaveAttribute('open');
    expect(dialog.className).not.toMatch(/(^|\s)flex(\s|$)/);
    expect(dialog.className).not.toMatch(/(^|\s)flex-col(\s|$)/);
    expect(dialog.className).toContain('open:flex');
    expect(dialog.className).toContain('open:flex-col');
  });

  it('keeps exactly one scroll area — the body, not the window', () => {
    // Регрессия: окно и тело ограничивали высоту каждый по-своему, и на
    // длинном содержимом рядом появлялись две полосы прокрутки.
    renderModal();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('overflow-hidden');
    const scrollers = Array.from(dialog.querySelectorAll('div')).filter((node) =>
      node.className.includes('overflow-y-auto'),
    );
    expect(scrollers).toHaveLength(1);
    expect(scrollers[0]?.className).toContain('flex-1');
  });

  it('leaves the description wiring out when there is no description', () => {
    const { container } = renderModal();
    expect(dialogIn(container)).not.toHaveAttribute('aria-describedby');
  });

  it('renders the footer actions', () => {
    renderModal({ footer: <button type="button">Перезапустить</button> });
    expect(screen.getByRole('button', { name: 'Перезапустить' })).toBeInTheDocument();
  });

  it('moves focus inside the dialog when it opens', () => {
    const { container } = renderModal();
    expect(document.activeElement).not.toBe(document.body);
    expect(dialogIn(container).contains(document.activeElement)).toBe(true);
  });

  it('stays closed until asked to open', () => {
    const onClose = vi.fn();
    const { container, rerender } = render(modalWith({ open: false, onClose }));
    expect(dialogIn(container)).not.toHaveAttribute('open');

    rerender(modalWith({ open: true, onClose }));
    expect(dialogIn(container)).toHaveAttribute('open');
  });

  it('closes on Escape', () => {
    const { container, onClose } = renderModal();
    fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the dialog open on Escape when it is not dismissible', () => {
    const { container, onClose } = renderModal({ dismissible: false });
    fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(dialogIn(container)).toHaveAttribute('open');
  });

  it('reports a close exactly once per opening, though Escape fires cancel and close', () => {
    const onClose = vi.fn();
    const { container, rerender } = render(modalWith({ onClose }));

    fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(modalWith({ open: false, onClose }));
    rerender(modalWith({ open: true, onClose }));
    fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not report a close when the owner closes it through the prop', () => {
    const onClose = vi.fn();
    const { container, rerender } = render(modalWith({ onClose }));

    rerender(modalWith({ open: false, onClose }));
    expect(dialogIn(container)).not.toHaveAttribute('open');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes from the close button', () => {
    const { onClose } = renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes from the close button even when it is not dismissible', () => {
    const { onClose } = renderModal({ dismissible: false });
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on a backdrop click', () => {
    const { container, onClose } = renderModal();
    fireEvent.click(dialogIn(container));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores a click on the content inside the dialog', () => {
    const { onClose } = renderModal();
    fireEvent.click(screen.getByText('Сессия будет прервана.'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores a backdrop click when it is not dismissible', () => {
    const { container, onClose } = renderModal({ dismissible: false });
    fireEvent.click(dialogIn(container));
    expect(onClose).not.toHaveBeenCalled();
  });
  describe('when the owner ignores a close request', () => {
    // Регрессия: после отклонённого onClose (AlertDialog во время busy) флаг «уже уведомили»
    // оставался сброшенным, и окно рассинхронизировалось с пропом.
    it('still reports every later click on the close button', () => {
      const { onClose } = renderModal();
      const closeButton = screen.getByRole('button', { name: 'Закрыть' });

      fireEvent.click(closeButton);
      fireEvent.click(closeButton);

      expect(onClose).toHaveBeenCalledTimes(2);
    });

    it('keeps the dialog open after Escape and keeps reporting close requests', () => {
      const { container, onClose } = renderModal();

      fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(dialogIn(container)).toHaveAttribute('open');

      fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      fireEvent.keyDown(dialogIn(container), { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(3);
      expect(dialogIn(container)).toHaveAttribute('open');
    });

    it('reopens a dialog the browser closed natively while the prop keeps it open', () => {
      const { container, onClose } = renderModal();

      act(() => dialogIn(container).close());

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(dialogIn(container)).toHaveAttribute('open');
    });

    it('does not report the native close that follows a non-cancelable Escape twice', () => {
      // Chrome перестаёт давать отменять `cancel` на повторный Escape без
      // активации пользователя: тогда за ним всё равно приходит `close`.
      const { container, onClose } = renderModal();
      const dialog = dialogIn(container);

      act(() => {
        dialog.dispatchEvent(new Event('cancel', { cancelable: false }));
        dialog.close();
      });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(dialog).toHaveAttribute('open');
    });
  });

  it('does not close when a press starts inside the panel and ends on the backdrop', () => {
    const { container, onClose } = renderModal();
    fireEvent.mouseDown(screen.getByText('Сессия будет прервана.'));
    fireEvent.click(dialogIn(container));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on a backdrop click after an earlier drag out of the panel', () => {
    const { container, onClose } = renderModal();
    fireEvent.mouseDown(screen.getByText('Сессия будет прервана.'));
    fireEvent.click(dialogIn(container));
    fireEvent.mouseDown(dialogIn(container));
    fireEvent.click(dialogIn(container));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reopens a non-dismissible dialog that the browser closed natively', () => {
    const { container, onClose } = renderModal({ dismissible: false });
    const dialog = dialogIn(container);
    act(() => dialog.close());
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog).toHaveAttribute('open');
  });
});
