import { useState, type KeyboardEvent } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { Info, X } from 'lucide-react';
import {
  COLLAB_MAX,
  COLLAB_MESSAGES,
  INSTAGRAM_HANDLE_REGEX,
  normalizeInstagramHandle,
} from '@crmsociais/shared';
import { Input } from '@/components/ui/input';
import type { ComposerValues } from './composer-form';
import { FieldIssues } from './fields';

const FIELD = 'networks.INSTAGRAM.collaborators' as const;

/** Por que um @ digitado não entra na lista (COL-01.2); `null` = pode entrar. */
function entryProblem(handle: string, current: readonly string[], own: readonly string[]): string | null {
  if (current.length >= COLLAB_MAX) return COLLAB_MESSAGES.TOO_MANY;
  if (!INSTAGRAM_HANDLE_REGEX.test(handle)) return COLLAB_MESSAGES.HANDLE_INVALID;
  if (current.includes(handle)) return COLLAB_MESSAGES.REPEATED;
  if (own.includes(handle)) return COLLAB_MESSAGES.OWN_ACCOUNT;
  return null;
}

/**
 * "Colaboradores (até 3)" do destino Instagram (COL-01.1, COL-01.2, COL-01.4): @usuário + Enter ou
 * vírgula vira um chip removível. O que não pode entrar é recusado com a mensagem ao lado; os
 * problemas da validação do destino (`validateTarget`) aparecem no mesmo lugar.
 */
export function CollaboratorsField({
  ownUsernames,
  issues,
}: {
  /** `@` das contas do Instagram escolhidas, já normalizados. */
  ownUsernames: readonly string[];
  issues: readonly string[];
}) {
  const { control, setValue } = useFormContext<ComposerValues>();
  const collaborators = useWatch({ control, name: FIELD });
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const full = collaborators.length >= COLLAB_MAX;

  const add = (raw: string) => {
    const handle = normalizeInstagramHandle(raw);
    if (!handle) return;
    const refused = entryProblem(handle, collaborators, ownUsernames);
    setProblem(refused);
    if (refused) return;
    setValue(FIELD, [...collaborators, handle], { shouldDirty: true });
    setText('');
  };

  const remove = (handle: string) => {
    setValue(
      FIELD,
      collaborators.filter((item) => item !== handle),
      { shouldDirty: true },
    );
    setProblem(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add(text);
    } else if (event.key === 'Backspace' && text === '' && collaborators.length > 0) {
      remove(collaborators[collaborators.length - 1]!);
    }
  };

  const messages = [...new Set([...(problem ? [problem] : []), ...issues])];
  const describedBy = ['rede-instagram-colab-nota', messages.length ? 'rede-instagram-colab-erro' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div className="space-y-1.5">
      <label htmlFor="rede-instagram-colab" className="block font-medium">
        Colaboradores (até {COLLAB_MAX})
      </label>
      {collaborators.length > 0 && (
        <ul aria-label="Colaboradores" className="flex flex-wrap gap-1.5">
          {collaborators.map((handle) => (
            <li
              key={handle}
              className="inline-flex items-center gap-1 rounded-full border bg-secondary py-0.5 pr-1 pl-2.5 text-sm"
            >
              <span className="break-all">@{handle}</span>
              <button
                type="button"
                onClick={() => remove(handle)}
                className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-card hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <X aria-hidden className="size-3.5" />
                <span className="sr-only">Remover @{handle}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Input
        id="rede-instagram-colab"
        value={text}
        placeholder={full ? 'Limite de colaboradores atingido' : '@usuário e Enter'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={describedBy}
        aria-invalid={messages.length > 0}
        onChange={(event) => {
          const value = event.target.value;
          // Colar "@a, @b" adiciona os dois; o que vem depois da última vírgula fica no campo.
          if (value.includes(',')) {
            const parts = value.split(',');
            const rest = parts.pop() ?? '';
            let next = [...collaborators];
            let refused: string | null = null;
            let index = 0;
            for (; index < parts.length; index += 1) {
              const handle = normalizeInstagramHandle(parts[index]!);
              if (!handle) continue;
              refused = entryProblem(handle, next, ownUsernames);
              if (refused) break;
              next = [...next, handle];
            }
            if (next.length !== collaborators.length) setValue(FIELD, next, { shouldDirty: true });
            setProblem(refused);
            // O que foi recusado fica no campo, para a pessoa corrigir.
            setText([...parts.slice(index), rest].join(',').trimStart());
            return;
          }
          setText(value);
          if (problem) setProblem(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => text.trim() && add(text)}
      />
      <FieldIssues id="rede-instagram-colab-erro" messages={messages} />
      <p id="rede-instagram-colab-nota" className="flex gap-1.5 text-xs text-muted-foreground">
        <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {COLLAB_MESSAGES.INVITE_NOTE}
      </p>
    </div>
  );
}
