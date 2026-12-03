'use client';

import {
  type Column,
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  type OnChangeFn,
  type Row,
  type RowSelectionState,
  type SortingState,
  useReactTable,
} from '@tanstack/react-table';
import { cn } from 'cn';
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from 'lucide-react';
import * as React from 'react';
import { Button } from '@/components/shadcn/button';
import { Checkbox } from '@/components/shadcn/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/shadcn/table';

/**
 * shadcn DataTable (the TanStack Table recipe from ui.shadcn.com/docs/components/data-table)
 * on top of the shadcn Table. Sorting and row selection are optional and can be controlled
 * from outside, so a page with server-side sorting passes `manualSorting` and its own state.
 */
function DataTable<TData, TValue>({
  columns,
  data,
  getRowId,
  sorting: sortingProp,
  onSortingChange,
  manualSorting = false,
  rowSelection: rowSelectionProp,
  onRowSelectionChange,
  enableRowSelection = false,
  emptyLabel = 'Нет данных',
  rowClassName,
  className,
}: {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  getRowId?: (row: TData, index: number) => string;
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  manualSorting?: boolean;
  rowSelection?: RowSelectionState;
  onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  enableRowSelection?: boolean | ((row: Row<TData>) => boolean);
  emptyLabel?: React.ReactNode;
  rowClassName?: (row: Row<TData>) => string | undefined;
  className?: string;
}) {
  const [innerSorting, setInnerSorting] = React.useState<SortingState>([]);
  const [innerSelection, setInnerSelection] = React.useState<RowSelectionState>({});
  const sorting = sortingProp ?? innerSorting;
  const rowSelection = rowSelectionProp ?? innerSelection;

  const table = useReactTable({
    data,
    columns,
    ...(getRowId ? { getRowId } : {}),
    state: { sorting, rowSelection },
    onSortingChange: onSortingChange ?? setInnerSorting,
    onRowSelectionChange: onRowSelectionChange ?? setInnerSelection,
    enableRowSelection,
    manualSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div
      data-slot="data-table"
      className={cn('overflow-hidden rounded-lg border border-border', className)}
    >
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <TableHead
                  key={header.id}
                  colSpan={header.colSpan}
                  aria-sort={sortAria(header.column.getIsSorted())}
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(header.column.columnDef.header, header.getContext())}
                </TableHead>
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.length ? (
            table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                data-state={row.getIsSelected() ? 'selected' : undefined}
                className={rowClassName?.(row)}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))
          ) : (
            <TableRow>
              <TableCell
                colSpan={table.getVisibleLeafColumns().length}
                className="h-24 text-center text-muted-foreground"
              >
                {emptyLabel}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}

function sortAria(sorted: false | 'asc' | 'desc'): 'ascending' | 'descending' | undefined {
  if (sorted === 'asc') return 'ascending';
  if (sorted === 'desc') return 'descending';
  return undefined;
}

/** Sortable column header: a ghost button that cycles the column's sort. */
function DataTableColumnHeader<TData, TValue>({
  column,
  title,
  className,
}: {
  column: Column<TData, TValue>;
  title: React.ReactNode;
  className?: string;
}) {
  if (!column.getCanSort()) {
    return <div className={cn(className)}>{title}</div>;
  }
  const sorted = column.getIsSorted();
  const Icon = sorted === 'asc' ? ArrowUpIcon : sorted === 'desc' ? ArrowDownIcon : ArrowUpDownIcon;
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn('-ml-2 h-7 data-[sorted=false]:text-muted-foreground', className)}
      data-sorted={sorted ? 'true' : 'false'}
      onClick={column.getToggleSortingHandler()}
    >
      {title}
      <Icon data-icon="inline-end" aria-hidden="true" />
    </Button>
  );
}

/** Ready-made checkbox column for row selection; labels come from the caller. */
function dataTableSelectColumn<TData>({
  selectAllLabel,
  selectRowLabel,
}: {
  selectAllLabel: string;
  selectRowLabel: (row: Row<TData>) => string;
}): ColumnDef<TData> {
  return {
    id: 'select',
    enableSorting: false,
    enableHiding: false,
    header: ({ table }) => (
      <Checkbox
        checked={table.getIsAllPageRowsSelected()}
        indeterminate={table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()}
        onCheckedChange={(value) => table.toggleAllPageRowsSelected(value)}
        aria-label={selectAllLabel}
      />
    ),
    cell: ({ row }) => (
      <Checkbox
        checked={row.getIsSelected()}
        disabled={!row.getCanSelect()}
        onCheckedChange={(value) => row.toggleSelected(value)}
        aria-label={selectRowLabel(row)}
      />
    ),
  };
}

export { DataTable, DataTableColumnHeader, dataTableSelectColumn };
export type { ColumnDef as DataTableColumnDef, RowSelectionState, SortingState };
