// Variable weights, self-hosted: the panel must render identically offline and
// on a LAN-only host, so no Google Fonts round-trip. `--font-sans` prefers the
// system UI face and falls back to Inter where there isn't one (Linux, Windows).
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '../styles/globals.css';
import type { Metadata } from 'next';
import { TITLE_TEMPLATE } from '@/lib/page-title';

/**
 * Every page renders per request: the CSP allows inline scripts only with the request's nonce (`src/lib/csp.ts`),
 * which Next.js can stamp on hydration scripts only while rendering the request.
 */
export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return {
    // A page's own title comes from its `metadata` (`pageTitle`) and is slotted into the template.
    title: { default: 'Squad Admin Panel', template: TITLE_TEMPLATE },
    description: 'Опенсорсная self-hosted админ-панель для выделенных серверов Squad',
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <head>
        {/* Статический файл, а не inline: CSP разрешает inline только с nonce.
            Ставит сохранённую тему до первой отрисовки, без вспышки тёмного фона. */}
        <script src="/theme-init.js" />
      </head>
      <body>{children}</body>
    </html>
  );
}
