// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useManagedSegmentGuard } from './useManagedSegmentGuard';

const ADMINS = [
  'Group=Admin:kick',
  '//SQUAD-PANEL BEGIN',
  'Admin=76561198000000001:Admin',
  '//SQUAD-PANEL END',
  'Admin=76561198000000002:Admin',
].join('\n');

type ContentListener = (event: {
  changes: Array<{ range: { startLineNumber: number; endLineNumber: number } }>;
}) => void;

function fakeEditor() {
  let listener: ContentListener | null = null;
  const collection = { clear: vi.fn() };
  const editor = {
    onDidChangeModelContent: vi.fn((next: ContentListener) => {
      listener = next;
    }),
    trigger: vi.fn(),
    createDecorationsCollection: vi.fn(() => collection),
  };
  const monaco = {
    Range: class {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
      ) {}
    },
  };
  return {
    editor,
    monaco,
    collection,
    edit: (startLineNumber: number, endLineNumber: number) =>
      listener?.({ changes: [{ range: { startLineNumber, endLineNumber } }] }),
  };
}

function mount(
  result: { current: ReturnType<typeof useManagedSegmentGuard> },
  fake: ReturnType<typeof fakeEditor>,
) {
  act(() => {
    // The Monaco types are structural; the fake carries only what the hook calls.
    (result.current.handleEditorMount as (e: unknown, m: unknown) => void)(
      fake.editor,
      fake.monaco,
    );
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useManagedSegmentGuard', () => {
  it('decorates the managed lines of Admins.cfg once the editor mounts', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));

    mount(result, fake);

    expect(fake.editor.createDecorationsCollection).toHaveBeenCalledTimes(1);
    const [decorations] = fake.editor.createDecorationsCollection.mock.calls[0] as unknown as [
      Array<{ range: { startLineNumber: number; endLineNumber: number } }>,
    ];
    expect(decorations[0]?.range.startLineNumber).toBe(2);
    expect(decorations[0]?.range.endLineNumber).toBe(4);
  });

  it('decorates nothing for a file without a managed segment', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, false));

    mount(result, fake);

    expect(fake.editor.createDecorationsCollection).not.toHaveBeenCalled();
  });

  it('undoes an edit that touches the segment and flashes the notice', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));
    mount(result, fake);

    act(() => fake.edit(3, 3));

    expect(fake.editor.trigger).toHaveBeenCalledWith('managed-segment', 'undo', null);
    expect(result.current.segmentNotice).toBe(true);

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(result.current.segmentNotice).toBe(false);
  });

  it('catches an edit that spans the segment from outside', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));
    mount(result, fake);

    act(() => fake.edit(1, 5));

    expect(fake.editor.trigger).toHaveBeenCalledTimes(1);
  });

  it('lets edits above and below the segment through', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));
    mount(result, fake);

    act(() => fake.edit(1, 1));
    act(() => fake.edit(5, 5));

    expect(fake.editor.trigger).not.toHaveBeenCalled();
    expect(result.current.segmentNotice).toBe(false);
  });

  it('does not fight its own undo', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));
    mount(result, fake);
    // The undo itself changes the model: the listener must not undo that change again.
    fake.editor.trigger.mockImplementation(() => fake.edit(3, 3));

    act(() => fake.edit(3, 3));

    expect(fake.editor.trigger).toHaveBeenCalledTimes(1);
  });

  it('guards nothing when the file is not the managed Admins.cfg', () => {
    const fake = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, false));
    mount(result, fake);

    act(() => fake.edit(3, 3));

    expect(fake.editor.trigger).not.toHaveBeenCalled();
  });

  it('moves the decorations when the content changes', () => {
    const fake = fakeEditor();
    const { result, rerender } = renderHook(
      ({ content }: { content: string }) => useManagedSegmentGuard(content, true),
      { initialProps: { content: ADMINS } },
    );
    mount(result, fake);

    rerender({ content: `// header\n${ADMINS}` });

    expect(fake.collection.clear).toHaveBeenCalledTimes(1);
    expect(fake.editor.createDecorationsCollection).toHaveBeenCalledTimes(2);
  });

  it('re-applies the overlay on a fresh editor after returning from another tab', () => {
    const first = fakeEditor();
    const second = fakeEditor();
    const { result } = renderHook(() => useManagedSegmentGuard(ADMINS, true));

    mount(result, first);
    mount(result, second);

    expect(second.editor.createDecorationsCollection).toHaveBeenCalledTimes(1);
  });
});
