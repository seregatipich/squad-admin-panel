import { cn } from 'cn';
import { Loader2Icon } from 'lucide-react';

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: the spinner is the icon itself; an <output> wrapper would change its box
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label="Загрузка"
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  );
}

export { Spinner };
