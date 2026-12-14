import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { APP_NAME, useDocumentTitle } from '@/lib/use-document-title';
import { CNPJ, LEGAL_LINKS, RAZAO_SOCIAL, ULTIMA_ATUALIZACAO } from './legal-config';

/** Links discretos para as páginas públicas (rodapé do login e das próprias páginas). */
export function LegalLinks({ className }: { className?: string }) {
  return (
    <nav aria-label="Informações legais" className={className}>
      <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {LEGAL_LINKS.map((link) => (
          <li key={link.to}>
            <Link to={link.to} className="underline-offset-4 hover:text-foreground hover:underline">
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Página pública de texto legal: sem login, sem menu, leitura confortável. */
export function LegalLayout({ title, children }: { title: string; children: ReactNode }) {
  useDocumentTitle(title);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center bg-sidebar px-4 text-sidebar-foreground md:px-8">
        <Link to="/login" className="text-[0.9375rem] font-semibold">
          {APP_NAME}
        </Link>
      </header>
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-10">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Última atualização: {ULTIMA_ATUALIZACAO}</p>
        <div className="mt-8 space-y-6 leading-relaxed [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1 [&_p+p]:mt-2 [&_ul]:list-disc [&_ul]:pl-6">
          {children}
        </div>
      </main>
      <footer className="border-t px-4 py-6 text-center text-sm text-muted-foreground">
        <p>
          {RAZAO_SOCIAL} · CNPJ {CNPJ}
        </p>
        <LegalLinks className="mt-2" />
      </footer>
    </div>
  );
}
