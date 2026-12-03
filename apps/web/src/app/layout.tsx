// Self-hosted: the panel must render identically offline and on a LAN-only host.
// Mabry Pro is declared in globals.css; JetBrains Mono covers identifiers.
import '@fontsource-variable/jetbrains-mono';
import '../styles/globals.css';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { MockBoot } from '@/components/MockBoot';
import { TITLE_TEMPLATE } from '@/lib/page-title';
import { parseTheme, THEME_COOKIE, themeDocumentClass } from '@/lib/theme';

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

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="ru" className={themeDocumentClass(theme)}>
      <body>
        <MockBoot>{children}</MockBoot>
      </body>
    </html>
  );
}
