import { ButtonLink, EmptyState, PageContainer } from '@/components/ui';

/** Экран несуществующего адреса: в приложении с закладками и ссылками в отчётах устаревший адрес — обычное дело, поэтому оператору нужен очевидный путь назад. */
export default function NotFound() {
  return (
    <PageContainer width="reading">
      <EmptyState
        title="Страница не найдена"
        description="Адрес больше не существует или ссылка устарела."
        action={<ButtonLink href="/dashboard">На дашборд</ButtonLink>}
      />
    </PageContainer>
  );
}
