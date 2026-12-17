import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { APP_NAME, useDocumentTitle } from '@/lib/use-document-title';
import { LEGAL_INFO, LEGAL_LINKS, PENDING_FIELDS, isPending, type LegalField } from './legal-info';

/** Um dado de `LEGAL_INFO`. Marcador pendente aparece em destaque; e-mail vira link. */
export function Info({ field }: { field: LegalField }) {
  const value = LEGAL_INFO[field];
  if (isPending(value)) {
    return <mark className="rounded bg-amber-200 px-1 font-mono text-[0.85em] text-amber-950">{value}</mark>;
  }
  if (field === 'privacyEmail') {
    return (
      <a href={`mailto:${value}`} className="font-medium underline underline-offset-4">
        {value}
      </a>
    );
  }
  return <>{value}</>;
}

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

export type LegalSection = { id: string; title: string; content: ReactNode };

/** Página pública de texto legal: sem login, sem menu, largura de leitura e sumário. */
export function LegalLayout({
  title,
  intro,
  sections,
}: {
  title: string;
  intro: ReactNode;
  sections: LegalSection[];
}) {
  useDocumentTitle(title);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center bg-sidebar px-4 text-sidebar-foreground md:px-8">
        <Link to="/login" className="text-[0.9375rem] font-semibold">
          {APP_NAME}
        </Link>
      </header>
      <main className="mx-auto w-full max-w-[68ch] flex-1 px-4 py-10">
        {PENDING_FIELDS.length > 0 && (
          <p
            role="note"
            className="mb-8 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          >
            Rascunho: {PENDING_FIELDS.length} dado(s) da empresa ainda a preencher, marcados em amarelo.
          </p>
        )}
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Vigente desde {LEGAL_INFO.effectiveDate}</p>
        <div className="mt-6 leading-relaxed">{intro}</div>

        <nav aria-label="Sumário" className="mt-8 rounded-md border bg-muted/40 px-5 py-4 text-sm">
          <p className="font-medium">Nesta página</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            {sections.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`} className="underline-offset-4 hover:underline">
                  {section.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="mt-10 space-y-10 leading-relaxed [&_li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-6 [&_p+p]:mt-3 [&_p+ul]:mt-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ul+p]:mt-3">
          {sections.map((section, index) => (
            <section
              key={section.id}
              id={section.id}
              aria-labelledby={`${section.id}-title`}
              className="scroll-mt-6"
            >
              <h2 id={`${section.id}-title`} className="mb-3 text-lg font-semibold">
                {index + 1}. {section.title}
              </h2>
              {section.content}
            </section>
          ))}
        </div>
      </main>
      <footer className="border-t px-4 py-6 text-center text-sm text-muted-foreground">
        <p>
          {LEGAL_INFO.tradeName} · <Info field="legalName" /> · CNPJ <Info field="cnpj" />
        </p>
        <LegalLinks className="mt-2" />
      </footer>
    </div>
  );
}
