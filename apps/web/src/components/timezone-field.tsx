import type { UseFormRegisterReturn } from 'react-hook-form';
import { Field } from '@/components/auth/form-parts';
import { timezoneOptions } from '@/lib/format';

export function TimezoneField({ register, invalid }: { register: UseFormRegisterReturn; invalid: boolean }) {
  const listId = 'fusos-horarios';
  return (
    <>
      <Field
        label="Fuso horário"
        list={listId}
        autoComplete="off"
        spellCheck={false}
        hint="Identificador IANA, como America/Sao_Paulo."
        error={invalid ? 'Use um fuso válido, como America/Sao_Paulo.' : undefined}
        {...register}
      />
      <datalist id={listId}>
        {timezoneOptions().map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
    </>
  );
}
