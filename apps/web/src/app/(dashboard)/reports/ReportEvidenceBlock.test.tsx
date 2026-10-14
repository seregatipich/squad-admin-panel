// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReportEvidenceItem } from '@/lib/live-bus';
import { ReportEvidenceBlock } from './ReportEvidenceBlock';

afterEach(cleanup);

function evidence(overrides: Partial<ReportEvidenceItem>): ReportEvidenceItem {
  return {
    id: 'ev-1',
    kind: 'image',
    external_url: null,
    original_filename: 'shot.png',
    mime_type: 'image/png',
    size_bytes: 1024,
    title: null,
    ...overrides,
  };
}

describe('ReportEvidenceBlock', () => {
  it('streams an image through the authenticated media endpoint', () => {
    render(<ReportEvidenceBlock evidence={[evidence({ title: 'Скриншот киллфида' })]} />);

    const image = screen.getByRole('img', { name: 'Скриншот киллфида' });
    expect(image).toHaveAttribute('src', '/api/v1/media/ev-1/stream');
  });

  it('falls back to the file name for the alt text of an untitled image', () => {
    render(<ReportEvidenceBlock evidence={[evidence({})]} />);

    expect(screen.getByRole('img', { name: 'shot.png' })).toBeInTheDocument();
  });

  it('plays a video with controls from the same endpoint', () => {
    const { container } = render(
      <ReportEvidenceBlock
        evidence={[evidence({ id: 'ev-2', kind: 'video', mime_type: 'video/mp4' })]}
      />,
    );

    const video = container.querySelector('video');
    expect(video).toHaveAttribute('src', '/api/v1/media/ev-2/stream');
    expect(video).toHaveAttribute('controls');
  });

  it('opens an external link safely, labelled by the title', () => {
    render(
      <ReportEvidenceBlock
        evidence={[
          evidence({
            id: 'ev-3',
            kind: 'external_link',
            external_url: 'https://youtu.be/abc',
            title: 'Запись на YouTube',
          }),
        ]}
      />,
    );

    const link = screen.getByRole('link', { name: 'Запись на YouTube' });
    expect(link).toHaveAttribute('href', 'https://youtu.be/abc');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  it('never makes a non-http URL a navigable link', () => {
    render(
      <ReportEvidenceBlock
        evidence={[
          evidence({
            id: 'ev-5',
            kind: 'external_link',
            external_url: 'javascript:alert(1)',
            title: 'Подозрительная ссылка',
          }),
        ]}
      />,
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Подозрительная ссылка')).toBeInTheDocument();
  });

  it('draws nothing for an external link without a URL', () => {
    render(<ReportEvidenceBlock evidence={[evidence({ id: 'ev-4', kind: 'external_link' })]} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('keeps the heading with no evidence', () => {
    render(<ReportEvidenceBlock evidence={[]} />);

    expect(screen.getByRole('heading', { name: 'Доказательства' })).toBeInTheDocument();
  });
});
