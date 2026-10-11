'use client';

import { useId, useState } from 'react';
import { CloseIcon, IconButton } from '@/components/ui';

interface Props {
  tags: string[];
  onChange: (tags: string[]) => void;
  maxTags?: number;
  /** Длина тега не больше этого значения; совпадает с ограничением API (50). */
  maxTagLength?: number;
  /**
   * Доступное имя поля ввода. Видимой подписи у него нет — её даёт заголовок
   * группы настроек, — поэтому имя живёт в скрытом `<label>`.
   */
  label?: string;
}

/**
 * Поле ввода списка тегов: набранные теги показаны «пилюлями» слева, свободное
 * место справа занимает само поле.
 *
 * Раньше контейнер был `<fieldset>` без `<legend>`, который перехватывал клик и
 * нажатие клавиши, чтобы вручную перевести фокус на поле. И то и другое — обход
 * платформы: у набора полей без легенды нет доступного имени, а поле внутри
 * него оставалось безымянным для скринридера. Теперь имя даёт настоящий
 * `<label>`, а фокус ловится сам: поле растянуто на всю свободную ширину
 * строки, поэтому щелчок по пустому месту попадает именно в него.
 *
 * @param label Доступное имя поля; по умолчанию «Теги».
 * @param maxTagLength Максимальная длина тега; поле не даёт ввести больше.
 * Тег, который не принят (дубликат, превышен предел `maxTags`), не пропадает
 * молча: под полем появляется подсказка с причиной.
 */
export function TagInput({
  tags,
  onChange,
  maxTags = 20,
  maxTagLength = 50,
  label = 'Теги',
}: Props) {
  const [input, setInput] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const inputId = useId();
  const hintId = useId();

  function addTag(value: string) {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return;
    if (trimmed.length > maxTagLength) {
      setHint(`Тег длиннее ${maxTagLength} символов`);
      return;
    }
    if (tags.includes(trimmed)) {
      setHint(`Тег «${trimmed}» уже добавлен`);
      return;
    }
    if (tags.length >= maxTags) {
      setHint(`Достигнут предел: не больше ${maxTags} тегов`);
      return;
    }
    onChange([...tags, trimmed]);
    setInput('');
    setHint(null);
  }

  function removeTag(tag: string) {
    setHint(null);
    onChange(tags.filter((t) => t !== tag));
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1 rounded-ctl border border-line bg-raised px-2 py-1 focus-within:border-accent">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-0.5 rounded-sm border border-line-2 bg-raised py-0.5 pl-2 pr-0.5 text-2xs text-ink"
          >
            {tag}
            <IconButton
              icon={<CloseIcon className="size-3" />}
              label={`Удалить тег ${tag}`}
              tone="destructive"
              onClick={() => removeTag(tag)}
              className="rounded-sm"
            />
          </span>
        ))}
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        <input
          id={inputId}
          value={input}
          maxLength={maxTagLength}
          onChange={(e) => {
            setInput(e.target.value);
            setHint(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addTag(input);
            }
            if (e.key === 'Backspace' && input === '' && tags.length > 0) {
              const lastTag = tags[tags.length - 1];
              if (lastTag) removeTag(lastTag);
            }
          }}
          placeholder={tags.length === 0 ? 'Введите тег и нажмите Enter' : ''}
          aria-describedby={hint ? hintId : undefined}
          className="h-7 min-w-[80px] flex-1 border-none bg-transparent text-xs text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      {hint ? (
        <output id={hintId} className="mt-1 block text-2xs text-warn">
          {hint}
        </output>
      ) : null}
    </div>
  );
}
