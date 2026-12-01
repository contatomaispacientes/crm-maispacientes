import type { ComponentProps } from 'react';
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { type TotpCodeInput, TotpCodeSchema } from '@crmsociais/shared';
import { authErrorMessage } from '@/lib/auth-errors';
import { CODE_ERROR, CodeField, FormError, stripSpaces, SubmitButton } from './form-parts';

/** Um código do app para confirmar uma ação da própria conta (ativar ou desativar). */
export function TotpCodeForm<T>({
  submit,
  onDone,
  submitLabel,
  variant,
  className,
}: {
  submit: (input: TotpCodeInput) => Promise<T>;
  onDone: (result: T) => void;
  submitLabel: string;
  variant?: ComponentProps<typeof SubmitButton>['variant'];
  className?: string;
}) {
  const form = useForm<TotpCodeInput>({
    resolver: standardSchemaResolver(TotpCodeSchema),
    defaultValues: { code: '' },
  });
  const action = useMutation({
    mutationFn: submit,
    onSuccess: onDone,
    onError: () => {
      form.resetField('code');
      form.setFocus('code');
    },
  });

  return (
    <form
      noValidate
      className={`space-y-4 ${className ?? ''}`}
      onSubmit={form.handleSubmit((data) => action.mutate(data))}
    >
      <FormError>{action.isError && authErrorMessage(action.error)}</FormError>
      <CodeField
        error={form.formState.errors.code && CODE_ERROR}
        {...form.register('code', { setValueAs: stripSpaces })}
      />
      <SubmitButton className="w-full" variant={variant} pending={action.isPending}>
        {submitLabel}
      </SubmitButton>
    </form>
  );
}
