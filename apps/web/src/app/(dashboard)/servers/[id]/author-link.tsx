import Link from 'next/link';
import { type ActionAuthor, actionAuthorText } from '@/lib/moderation-actions';

/**
 * Автор записи журнала или метки: ник со ссылкой на профиль, пока ника нет — «игрок #id» (тоже
 * ссылкой); сервисный аккаунт и система — текстом. Ники приходят пачкой из `usePlayerNames`.
 */
export function AuthorLink({
  author,
  names,
}: {
  author: ActionAuthor;
  names: ReadonlyMap<number, string | null>;
}) {
  const text = actionAuthorText(author, author.kind === 'player' ? names.get(author.id) : null);
  return author.kind === 'player' ? (
    <Link className="hover:underline" href={`/all-players/${author.id}`}>
      {text}
    </Link>
  ) : (
    <>{text}</>
  );
}
