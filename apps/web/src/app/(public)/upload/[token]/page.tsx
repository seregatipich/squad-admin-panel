import type { Metadata } from 'next';
import { UploadClient } from './UploadClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Загрузка доказательства',
  description: 'Одноразовая ссылка для загрузки видео или скриншота без входа в панель.',
  robots: { index: false, follow: false },
};

interface UploadPageProps {
  params: Promise<{ token: string }>;
}

/**
 * Public, no-session upload page behind a one-time link. The token stays client-side — it goes to `UploadClient` and straight
 * to `POST /api/v1/public/media` as the `X-Upload-Token` header; this server component does not validate it, so an invalid
 * link fails at upload time with the same `403 invalid_upload_token` as a spent one and nothing leaks about which tokens exist.
 */
export default async function UploadPage({ params }: UploadPageProps) {
  const { token } = await params;
  return <UploadClient token={token} />;
}
