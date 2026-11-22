import type { ReactNode } from 'react';

const SIZE_CLASS = {
  md: 'h-8 px-3 text-xs pointer-coarse:h-10',
  sm: 'h-7 px-2.5 text-2xs pointer-coarse:h-10',
} as const;

/**
 * Link that downloads a file, styled as the secondary button of the same size (§6).
 *
 * A plain `<a>` and not `ButtonLink`: `next/link` intercepts the click and
 * turns it into client navigation, so the file would not download.
 *
 * @param href Export URL, served with a `Content-Disposition` attachment header.
 * @param size Button size to match; defaults to `md`.
 * @param download Also sets the `download` attribute, for exports built client-side.
 */
export function DownloadLink({
  href,
  size = 'md',
  download = false,
  children,
}: {
  href: string;
  size?: keyof typeof SIZE_CLASS;
  download?: boolean;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      download={download || undefined}
      className={`inline-flex ${SIZE_CLASS[size]} items-center justify-center gap-1.5 whitespace-nowrap rounded-ctl border border-line bg-raised font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2`}
    >
      {children}
    </a>
  );
}
