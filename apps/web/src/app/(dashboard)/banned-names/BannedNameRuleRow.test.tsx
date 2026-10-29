// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BannedNameRule } from '@/components/BannedNameRuleModal';
import { Table, TableBody } from '@/components/ui';
import { BannedNameRuleRow, hasRuleActions } from './BannedNameRuleRow';

afterEach(cleanup);

const RULE: BannedNameRule = {
  id: 'rule-row-1',
  pattern: 'RowPattern',
  match_type: 'substring',
  reason: 'Оскорбление',
  action: 'alert',
  is_active: false,
  author_name: null,
  created_at: '',
  hit_count: 0,
  last_hit_at: null,
};

function renderRow(rule: BannedNameRule, rights: { canMutate: boolean; canDelete: boolean }) {
  render(
    <Table ariaLabel="Правила">
      <TableBody>
        <BannedNameRuleRow
          rule={rule}
          highlighted={false}
          canMutate={rights.canMutate}
          canDelete={rights.canDelete}
          deleting={false}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </TableBody>
    </Table>,
  );
  return within(screen.getByRole('row'));
}

describe('BannedNameRuleRow', () => {
  it('shows a dash for a missing author and creation time, and the reason when there is one', () => {
    const row = renderRow(RULE, { canMutate: false, canDelete: false });

    expect(row.getByText('Оскорбление')).toBeTruthy();
    expect(row.getAllByText('—')).toHaveLength(3);
    expect(row.getByText('отключено')).toBeTruthy();
    expect(row.queryByRole('button')).toBeNull();
  });

  it('shows only the buttons the caller may use', () => {
    const row = renderRow(RULE, { canMutate: false, canDelete: true });

    expect(row.getByRole('button', { name: 'Удалить' })).toBeTruthy();
    expect(row.queryByRole('button', { name: 'Изменить' })).toBeNull();
  });
});

describe('hasRuleActions', () => {
  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
  ])('canMutate=%s canDelete=%s -> %s', (canMutate, canDelete, expected) => {
    expect(hasRuleActions(canMutate, canDelete)).toBe(expected);
  });
});
