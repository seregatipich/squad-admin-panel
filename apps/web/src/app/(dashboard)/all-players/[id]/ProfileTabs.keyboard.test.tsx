// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProfileTabPanel, ProfileTabs } from './ProfileTabs';

function renderTabs() {
  render(
    <ProfileTabs>
      <ProfileTabPanel slug="history" label="История">
        <p>история</p>
      </ProfileTabPanel>
      <ProfileTabPanel slug="marks" label="Метки">
        <p>метки</p>
      </ProfileTabPanel>
      <ProfileTabPanel slug="notes" label="Заметки">
        <p>заметки</p>
      </ProfileTabPanel>
    </ProfileTabs>,
  );
  return screen.getAllByRole('tab');
}

beforeEach(() => {
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

// WAI-ARIA APG Tabs: one tab stop in the row, arrows/Home/End move between tabs.
describe('ProfileTabs — клавиатура', () => {
  it('оставляет в порядке Tab только выбранную вкладку', () => {
    const tabs = renderTabs();
    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
  });

  it('ArrowRight и ArrowLeft переключают вкладки по кругу вместе с фокусом', () => {
    const tabs = renderTabs();
    const [history, marks] = tabs as [HTMLElement, HTMLElement];
    const all = tabs[tabs.length - 1] as HTMLElement;

    fireEvent.keyDown(history, { key: 'ArrowRight' });
    expect(marks).toHaveFocus();
    expect(marks).toHaveAttribute('aria-selected', 'true');
    expect(marks).toHaveAttribute('tabindex', '0');
    expect(history).toHaveAttribute('tabindex', '-1');

    fireEvent.keyDown(marks, { key: 'ArrowLeft' });
    expect(history).toHaveFocus();

    fireEvent.keyDown(history, { key: 'ArrowLeft' });
    expect(all).toHaveFocus();
    expect(all).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(all, { key: 'ArrowRight' });
    expect(history).toHaveFocus();
  });

  it('Home и End прыгают на первую и последнюю вкладку', () => {
    const tabs = renderTabs();
    const first = tabs[0] as HTMLElement;
    const last = tabs[tabs.length - 1] as HTMLElement;

    fireEvent.keyDown(first, { key: 'End' });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(last, { key: 'Home' });
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute('aria-selected', 'true');
  });

  it('пишет выбранную вкладку в хеш, как и при щелчке', () => {
    const tabs = renderTabs();
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(window.location.hash).toBe('#marks');
  });

  it('не перехватывает остальные клавиши', () => {
    const tabs = renderTabs();
    const first = tabs[0] as HTMLElement;
    const notPrevented = fireEvent.keyDown(first, { key: 'a' });
    expect(notPrevented).toBe(true);
    expect(first).toHaveAttribute('aria-selected', 'true');
  });
});
