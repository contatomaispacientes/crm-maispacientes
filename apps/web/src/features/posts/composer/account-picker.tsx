import { useState } from 'react';
import { Link } from 'react-router';
import { Check, ChevronsUpDown, TriangleAlert, Unlink, X } from 'lucide-react';
import { PLATFORM_LABELS, type SocialAccountDto } from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { cn } from '@/lib/utils';

/**
 * Contas que o composer oferece: todas, menos as `DISCONNECTED` que ainda não são destino do post
 * (CMP-04.2).
 */
export function pickableAccounts(accounts: readonly SocialAccountDto[], currentTargets: readonly string[]) {
  return accounts.filter(
    (account) => account.status !== 'DISCONNECTED' || currentTargets.includes(account.id),
  );
}

export const reconnectPath = (locationId: string) => `/l/${locationId}/contas`;

function AccountAvatar({ account }: { account: SocialAccountDto }) {
  if (account.avatarUrl) {
    return <img src={account.avatarUrl} alt="" className="size-7 shrink-0 rounded-full object-cover" />;
  }
  return (
    <span
      aria-hidden
      className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-xs font-semibold"
    >
      {account.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

const STATUS_TEXT = { NEEDS_REAUTH: 'Precisa reconectar', DISCONNECTED: 'Desconectada' } as const;

/**
 * Escolha das contas de destino (CMP-04.2): combobox com busca, "Selecionar todas" e "Limpar";
 * abaixo, as contas escolhidas com o status e o atalho "Reconectar" quando preciso.
 */
export function AccountPicker({
  locationId,
  accounts,
  value,
  onChange,
  readOnly,
}: {
  locationId: string;
  /** Já filtradas por `pickableAccounts`. */
  accounts: readonly SocialAccountDto[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = value.flatMap((id) => accounts.find((account) => account.id === id) ?? []);
  const toggle = (id: string) =>
    onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  const selectable = accounts.filter((account) => account.status !== 'DISCONNECTED');

  return (
    <section aria-labelledby="composer-contas" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="composer-contas" className="font-semibold">
          Contas
        </h2>
        {!readOnly && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" aria-haspopup="listbox">
                <ChevronsUpDown aria-hidden />
                Escolher contas
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-0">
              <Command label="Contas da sub-conta">
                <CommandInput placeholder="Buscar conta" aria-label="Buscar conta" />
                <div className="flex gap-2 border-b px-2 py-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      onChange([...value, ...selectable.map((a) => a.id).filter((id) => !value.includes(id))])
                    }
                  >
                    Selecionar todas
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => onChange([])}>
                    Limpar
                  </Button>
                </div>
                <CommandList aria-label="Contas">
                  <CommandEmpty>Nenhuma conta encontrada.</CommandEmpty>
                  {accounts.map((account) => {
                    const checked = value.includes(account.id);
                    return (
                      <CommandItem
                        key={account.id}
                        value={`${account.name} ${account.username ?? ''} ${PLATFORM_LABELS[account.platform]} ${account.id}`}
                        onSelect={() => toggle(account.id)}
                        aria-checked={checked}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'grid size-4 place-items-center rounded-sm border',
                            checked && 'border-primary bg-primary text-primary-foreground',
                          )}
                        >
                          {checked && <Check className="size-3" />}
                        </span>
                        <AccountAvatar account={account} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{account.name}</span>
                          <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <PlatformIcon platform={account.platform} className="size-3" />
                            {PLATFORM_LABELS[account.platform]}
                            {account.status !== 'ACTIVE' && (
                              <span className="text-warning">· {STATUS_TEXT[account.status]}</span>
                            )}
                          </span>
                        </span>
                        {checked && <span className="sr-only">(escolhida)</span>}
                      </CommandItem>
                    );
                  })}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        )}
      </div>

      {selected.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-muted-foreground">
          Nenhuma conta escolhida.
        </p>
      ) : (
        <ul aria-label="Contas escolhidas" className="divide-y rounded-md border">
          {selected.map((account) => (
            <li key={account.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <AccountAvatar account={account} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{account.name}</p>
                <p className="flex items-center gap-1 text-xs text-muted-foreground">
                  <PlatformIcon platform={account.platform} className="size-3" />
                  {PLATFORM_LABELS[account.platform]}
                  {account.username && <span>· @{account.username}</span>}
                </p>
              </div>
              {account.status === 'NEEDS_REAUTH' && (
                <span className="flex items-center gap-2 text-sm text-warning">
                  <TriangleAlert aria-hidden className="size-4" />
                  {account.statusReasonLabel ?? STATUS_TEXT.NEEDS_REAUTH}
                  <Link
                    to={reconnectPath(locationId)}
                    className="font-medium text-primary underline-offset-4 hover:underline"
                    aria-label={`Reconectar ${account.name}`}
                  >
                    Reconectar
                  </Link>
                </span>
              )}
              {account.status === 'DISCONNECTED' && (
                <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Unlink aria-hidden className="size-4" />
                  {STATUS_TEXT.DISCONNECTED}
                </span>
              )}
              {!readOnly && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remover ${account.name}`}
                  onClick={() => toggle(account.id)}
                >
                  <X aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
