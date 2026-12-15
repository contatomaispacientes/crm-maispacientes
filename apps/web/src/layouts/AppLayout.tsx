import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { ChevronsUpDown, LogOut, Menu, UserRound } from 'lucide-react';
import { logout, useSession } from '@/lib/auth';
import { AGENCY_ROLE_LABEL } from '@/lib/labels';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import {
  LocationProvider,
  useCurrentLocation,
  useLocationStatus,
} from '@/features/location/location-context';
import { AttentionBanner } from '@/features/connections/attention-banner';
import { NotificationBell } from '@/features/notifications/notification-bell';
import { useMediaQuery } from '@/lib/use-media-query';
import { LocationChip } from '@/components/location-chip';
import { LocationSwitcher } from '@/components/location-switcher';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { AGENCY_ITEMS, LOCATION_SECTIONS, locationPath } from './navigation';

/**
 * Casca das telas autenticadas (FND-11.2): trilho lateral com o seletor de sub-conta no topo; abaixo
 * de 768 px, barra superior e o mesmo trilho numa gaveta. O sino (NOT-01.1) fica no topo: na barra
 * do conteúdo no desktop e na barra superior no celular (um só por vez).
 */
export function AppLayout() {
  return (
    <LocationProvider>
      <Shell />
    </LocationProvider>
  );
}

function Shell() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useCurrentLocation();
  const status = useLocationStatus();
  const can = useCan();
  const wide = useMediaQuery('(min-width: 768px)');

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a
        href="#conteudo"
        className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Pular para o conteúdo
      </a>

      <aside
        aria-label="Menu principal"
        className="sticky top-0 hidden h-dvh flex-col bg-sidebar text-sidebar-foreground md:flex"
      >
        <Rail />
      </aside>

      <header className="sticky top-0 z-40 flex h-14 items-center gap-2 bg-sidebar px-2 text-sidebar-foreground md:hidden">
        <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
          <SheetTrigger className="grid size-10 place-items-center rounded-md hover:bg-sidebar-hover focus-visible:outline-sidebar-highlight">
            <Menu aria-hidden className="size-5" />
            <span className="sr-only">Abrir menu</span>
          </SheetTrigger>
          <SheetContent className="border-0 bg-sidebar text-sidebar-foreground" closeLabel="Fechar menu">
            <SheetTitle className="sr-only">Menu</SheetTitle>
            <SheetDescription className="sr-only">Sub-conta, seções e conta</SheetDescription>
            <Rail onNavigate={() => setDrawerOpen(false)} />
          </SheetContent>
        </Sheet>
        {location ? (
          <span className="flex min-w-0 items-center gap-2">
            <LocationChip id={location.id} name={location.name} size="sm" />
            <span className="truncate font-semibold">{location.name}</span>
          </span>
        ) : status === 'loading' ? (
          <span className="text-sidebar-muted">Carregando a sub-conta…</span>
        ) : (
          <span className="font-semibold">
            {status === 'error' ? 'Sub-conta indisponível' : 'Mais Pacientes'}
          </span>
        )}
        {!wide && (
          <NotificationBell className="ml-auto shrink-0 hover:bg-sidebar-hover focus-visible:outline-sidebar-highlight" />
        )}
      </header>

      <div className="min-w-0">
        {wide && (
          <div className="sticky top-0 z-30 flex h-12 items-center justify-end border-b bg-background/95 px-6 backdrop-blur">
            <NotificationBell className="text-muted-foreground hover:bg-accent hover:text-foreground" />
          </div>
        )}
        <main id="conteudo" tabIndex={-1} className="min-w-0 px-4 py-6 outline-none md:px-8 md:py-8">
          <div className="mx-auto max-w-6xl">
            {location && can('SOCIAL_ACCOUNTS_VIEW') && <AttentionBanner locationId={location.id} />}
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}

function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const location = useCurrentLocation();
  const status = useLocationStatus();
  const can = useCan();
  const sections = location ? LOCATION_SECTIONS.filter((section) => can(section.permission)) : [];
  const agencyItems = AGENCY_ITEMS.filter((item) => !item.permission || can(item.permission));

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-sidebar-border p-3 pr-12 md:pr-3">
        <LocationSwitcher current={location} status={status} onNavigate={onNavigate} />
      </div>

      <nav aria-label="Seções" className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
        {status === 'loading' && (
          <div aria-hidden className="space-y-2 px-2.5">
            <Skeleton className="h-3 w-16 bg-sidebar-hover" />
            <Skeleton className="h-5 w-28 bg-sidebar-hover" />
            <Skeleton className="h-5 w-36 bg-sidebar-hover" />
          </div>
        )}
        {sections.length > 0 && location && (
          <NavGroup title="Sub-conta">
            {sections.map((section) => (
              <RailLink
                key={section.segment}
                to={locationPath(location.id, section.segment)}
                icon={section.icon}
                label={section.label}
                onNavigate={onNavigate}
              />
            ))}
          </NavGroup>
        )}
        {agencyItems.length > 0 && (
          <NavGroup title="Agência">
            {agencyItems.map((item) => (
              <RailLink
                key={item.to}
                to={item.to}
                icon={item.icon}
                label={item.label}
                onNavigate={onNavigate}
              />
            ))}
          </NavGroup>
        )}
      </nav>

      <div className="border-t border-sidebar-border p-3">
        <UserMenu onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function NavGroup({ title, children }: { title: string; children: React.ReactNode }) {
  const id = `nav-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <div>
      <h2 id={id} className="px-2.5 pb-1.5 text-xs font-medium text-sidebar-muted">
        {title}
      </h2>
      <ul aria-labelledby={id} className="space-y-0.5">
        {children}
      </ul>
    </div>
  );
}

function RailLink({
  to,
  icon: Icon,
  label,
  onNavigate,
}: {
  to: string;
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  label: string;
  onNavigate?: () => void;
}) {
  return (
    <li>
      <NavLink
        to={to}
        onClick={onNavigate}
        className={({ isActive }) =>
          cn(
            'group flex h-9 items-center gap-2.5 rounded-md px-2.5 font-medium transition-colors duration-150 ease-out focus-visible:outline-sidebar-highlight',
            isActive
              ? 'bg-sidebar-active text-white'
              : 'text-sidebar-foreground/85 hover:bg-sidebar-hover hover:text-sidebar-foreground',
          )
        }
      >
        {({ isActive }) => (
          <>
            <Icon
              aria-hidden
              className={cn(
                'size-4',
                isActive
                  ? 'text-sidebar-highlight'
                  : 'text-sidebar-muted group-hover:text-sidebar-foreground',
              )}
            />
            {label}
          </>
        )}
      </NavLink>
    </li>
  );
}

function UserMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useSession();
  const navigate = useNavigate();
  if (!user) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-sidebar-hover data-[state=open]:bg-sidebar-hover focus-visible:outline-sidebar-highlight"
        aria-label={`Conta de ${user.name}`}
      >
        <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-sidebar-hover">
          <UserRound className="size-4 text-sidebar-muted" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{user.name}</span>
          <span className="block text-xs text-sidebar-muted">{AGENCY_ROLE_LABEL[user.agencyRole]}</span>
        </span>
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-sidebar-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-[var(--radix-dropdown-menu-trigger-width)]">
        <DropdownMenuLabel className="truncate text-muted-foreground">{user.email}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            onNavigate?.();
            navigate('/conta');
          }}
        >
          <UserRound aria-hidden />
          Minha conta
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            onNavigate?.();
            void logout().then(() => navigate('/login', { replace: true }));
          }}
        >
          <LogOut aria-hidden />
          Sair
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
