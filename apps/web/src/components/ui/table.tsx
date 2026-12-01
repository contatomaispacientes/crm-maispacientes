import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export const Table = ({ className, ...props }: ComponentProps<'table'>) => (
  <div className="overflow-x-auto">
    <table className={cn('w-full text-left text-sm', className)} {...props} />
  </div>
);
export const THead = (props: ComponentProps<'thead'>) => (
  <thead className="border-b text-muted-foreground" {...props} />
);
export const TBody = (props: ComponentProps<'tbody'>) => <tbody className="divide-y" {...props} />;
export const Th = ({ className, ...props }: ComponentProps<'th'>) => (
  <th scope="col" className={cn('px-3 py-2.5 text-xs font-medium whitespace-nowrap', className)} {...props} />
);
export const Td = ({ className, ...props }: ComponentProps<'td'>) => (
  <td className={cn('px-3 py-3 align-middle', className)} {...props} />
);
