import { Link } from 'react-router';
import { Compass } from 'lucide-react';
import { useDocumentTitle } from '@/lib/use-document-title';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/states';

/**
 * 404 da aplicação. Vale também para rota sem permissão e sub-conta sem acesso (FND-11.5,
 * FND-06.2): a tela não diz se o recurso existe.
 */
export function NotFound() {
  useDocumentTitle('Página não encontrada');
  return (
    <EmptyState
      headingLevel="h1"
      icon={<Compass aria-hidden className="size-6" />}
      title="Página não encontrada"
      description="O endereço não existe ou você não tem acesso a ele."
      action={
        <Button asChild variant="outline" size="sm">
          <Link to="/">Ir para o início</Link>
        </Button>
      }
    />
  );
}
