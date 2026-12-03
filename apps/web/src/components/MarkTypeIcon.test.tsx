// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MarkTypeIcon } from './MarkTypeIcon';

afterEach(cleanup);

describe('MarkTypeIcon', () => {
  it('draws an icon for a seeded type and for an unknown code alike', () => {
    for (const code of ['aimbot', 'future_cheat', '']) {
      const { container, unmount } = render(<MarkTypeIcon code={code} className="size-3" />);
      expect(container.querySelector('svg')).not.toBeNull();
      unmount();
    }
  });
});
