// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DownloadLink } from './DownloadLink';

afterEach(cleanup);

describe('DownloadLink', () => {
  it('renders a plain link to the export URL, sized like the md button by default', () => {
    render(<DownloadLink href="/api/v1/x/export">Экспорт CSV</DownloadLink>);
    const link = screen.getByRole('link', { name: 'Экспорт CSV' });
    expect(link).toHaveAttribute('href', '/api/v1/x/export');
    expect(link).not.toHaveAttribute('download');
    expect(link.className).toContain('h-8');
  });

  it('sets the download attribute and the sm size on request', () => {
    render(
      <DownloadLink href="blob:csv" size="sm" download>
        CSV
      </DownloadLink>,
    );
    const link = screen.getByRole('link', { name: 'CSV' });
    expect(link).toHaveAttribute('download');
    expect(link.className).toContain('h-7');
  });
});
