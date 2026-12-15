import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';

describe('Toaster', () => {
  it('[LOP-04.4] toasts no canto inferior direito, longe de "Importar CSV" e da troca de visão', async () => {
    render(<Toaster />);
    act(() => {
      toast.success('1 post importado.');
    });
    expect(await screen.findByText('1 post importado.')).toBeInTheDocument();
    const list = document.querySelector('[data-sonner-toaster]');
    expect(list).toHaveAttribute('data-y-position', 'bottom');
    expect(list).toHaveAttribute('data-x-position', 'right');
  });
});
