'use client';

/** Раздел профиля в ряду «вкладок»: якорь на странице и подпись. */
export interface ProfileSection {
  id: string;
  label: string;
}

/**
 * Ряд «вкладок» профиля (§2.C: Обзор · Наказания · Заметки · Доказательства · Чат · Онлайн).
 * Это переходы по якорям, а не скрытие блоков: все карточки остаются на странице, как раньше,
 * ссылки вида `/all-players/:id#notes` из ленты заметок теперь ведут к своему блоку.
 * На телефоне ряд прокручивается вбок (макет `player-profile-mobile.png`).
 */
export function ProfileSectionNav({ sections }: { sections: readonly ProfileSection[] }) {
  return (
    <nav
      aria-label="Разделы профиля"
      // Затухание правого края на узком экране: видно, что ряд прокручивается вбок (§1.7, review-pkg4 W4а).
      className="-mx-1 overflow-x-auto px-1 max-md:[mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)] max-md:[-webkit-mask-image:linear-gradient(to_right,#000_calc(100%-2.5rem),transparent)]"
    >
      <ul className="flex w-max min-w-full gap-1 border-b border-line">
        {sections.map((section) => (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              className="-mb-px inline-flex h-9 items-center whitespace-nowrap border-b-2 border-transparent px-3 text-[13px] text-ink-3 no-underline transition-colors duration-150 hover:border-line-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-10"
            >
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Класс обёртки блока-цели: якорь не прячется под липкой шапкой панели и рядом вкладок. */
export const PROFILE_ANCHOR = 'scroll-mt-[calc(var(--chrome-h,48px)+1rem)]';
