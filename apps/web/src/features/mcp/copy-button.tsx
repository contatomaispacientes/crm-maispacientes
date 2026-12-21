import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

/** Botão "Copiar" com retorno "Copiado"; `getText` pode buscar dados antes de copiar. */
export function CopyButton({
  getText,
  label = 'Copiar',
  copiedLabel = 'Copiado',
  announce,
  size = 'lg',
}: {
  getText: () => string | Promise<string>;
  label?: string;
  copiedLabel?: string;
  /** Texto lido pelo leitor de tela depois de copiar. */
  announce: string;
  size?: 'sm' | 'lg' | 'default';
}) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      await navigator.clipboard.writeText(await getText());
      setCopied(true);
    } catch {
      toast.error('Não foi possível copiar. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        type="button"
        size={size}
        variant={copied ? 'outline' : 'default'}
        disabled={busy}
        aria-busy={busy}
        onClick={() => void copy()}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        {copied ? copiedLabel : label}
      </Button>
      <span aria-live="polite" className="sr-only">
        {copied ? announce : ''}
      </span>
    </>
  );
}
