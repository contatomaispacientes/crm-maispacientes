import { cn } from '@/lib/utils';
import { locationColor, locationInitials } from '@/lib/location-color';

/** Marca da sub-conta: as iniciais sobre a cor própria dela. O nome vai sempre ao lado. */
export function LocationChip({
  id,
  name,
  size = 'md',
  className,
}: {
  id: string;
  name: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-md font-semibold text-location-ink tabular',
        size === 'md' ? 'size-8 text-xs' : 'size-6 text-[0.6875rem]',
        className,
      )}
      style={{ backgroundColor: locationColor(id) }}
    >
      {locationInitials(name)}
    </span>
  );
}
