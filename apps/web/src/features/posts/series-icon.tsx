import { Repeat } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Marca de post que faz parte de uma repetição (LOP-02.6), no cartão do calendário e na lista. */
export function SeriesIcon({ className }: { className?: string }) {
  return (
    <Repeat role="img" aria-hidden={false} aria-label="Post recorrente" className={cn('shrink-0', className)}>
      <title>Post recorrente</title>
    </Repeat>
  );
}
