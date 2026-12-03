import type { ReactNode } from 'react';

/** Имя процесса, файла, команда, путь или право в тексте для админа — моноширинно (§1.2). */
export function Code({ children }: { children: ReactNode }) {
  return <code className="break-all rounded-ctl bg-raised px-1 font-mono">{children}</code>;
}
