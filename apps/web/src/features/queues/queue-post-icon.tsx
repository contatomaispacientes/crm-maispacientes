import { ListOrdered } from 'lucide-react';
import { Link } from 'react-router';
import type { PostDetail } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { queuePath } from './queue-picker-dialog';

/** Marca de post criado por uma fila (FIL-04.2), no cartão do calendário e na lista. */
export function QueuePostIcon({ className }: { className?: string }) {
  return (
    <ListOrdered
      role="img"
      aria-hidden={false}
      aria-label="Post da fila"
      className={cn('shrink-0', className)}
    >
      <title>Post da fila</title>
    </ListOrdered>
  );
}

/** "Da fila: <nome>" no detalhe do post, com link para a fila (FIL-04.2). */
export function QueueOrigin({ locationId, post }: { locationId: string; post: PostDetail }) {
  if (!post.queue) return null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
      <ListOrdered aria-hidden className="size-4 shrink-0" />
      Da fila:{' '}
      <Link
        to={queuePath(locationId, post.queue.id)}
        className="font-medium text-primary underline-offset-4 hover:underline"
      >
        {post.queue.name}
      </Link>
    </p>
  );
}
