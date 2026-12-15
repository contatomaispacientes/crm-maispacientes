# ADR-025 — Relatório mensal em PDF com `pdfkit`; CSV de exportação sem biblioteca

**Status:** Aceito · 15/12/2026 · Spec 07 (aprovada pelo dono em modo entrega, decisão 3)

## Contexto
A spec 07 traz o relatório mensal em PDF da sub-conta (logo e nome da agência, seis KPIs com comparação, gráfico de barras do alcance diário, top 5 posts), baixado nas Estatísticas e enviado por e-mail pelo worker todo dia 1º. Precisa sair em até 10 s (p95) para 300 destinos publicados (REL-03.4) e rodar nos mesmos contêineres da api e do worker, na VPS compartilhada (ADR-010).

As opções eram: renderizar HTML num navegador sem interface (Puppeteer/Playwright com Chromium, reaproveitando os gráficos do Recharts), uma biblioteca de layout declarativo (`pdfmake`, `@react-pdf/renderer`) ou desenhar com as primitivas do `pdfkit`.

A exportação CSV (REL-02) precisa de UTF-8 com BOM, separador `;`, decimais com vírgula e a defesa contra injeção de fórmula (REL-02.5).

## Decisão
- **`pdfkit` (MIT, JavaScript puro) no `apps/server`**, com `@types/pdfkit` só em desenvolvimento. Sem Chromium: a imagem não cresce centenas de MB, não há processo de navegador para vigiar e o tempo de geração fica em dezenas de milissegundos. As fontes padrão (Helvetica, WinAnsi) cobrem os acentos do pt-BR sem embutir arquivo de fonte.
- **Layout fixo de uma página A4**, desenhado em `modules/reports/monthly-report.pdf.ts`: cabeçalho, grade de KPIs, gráfico de barras com retângulos e texto do `pdfkit`, tabela do top 5 e rodapé. Números com `Intl.NumberFormat('pt-BR')`.
- **Logo por arquivo** (`REPORT_LOGO_PATH`, PNG ou JPEG, opcional), lido do disco do contêiner; sem ele, só o nome da agência em texto (decisão 2 da spec).
- **CSV sem biblioteca:** `toCsv` e `formatDecimalBr` em `packages/shared/src/csv-export.ts`, funções puras testadas, como o leitor de CSV da spec 06 (ADR-024).

## Consequências
- O visual do PDF é simples e não reaproveita os componentes do web; mudar o layout é mexer em código de desenho, não em CSS.
- Fontes fora do WinAnsi (emojis, alfabetos não latinos nas legendas) não aparecem nas fontes padrão: o render precisa limpar o texto dos posts para o que a fonte cobre. Se for preciso mostrar esses caracteres, embutir uma fonte TTF em novo ADR.
- Relatórios com várias páginas, modelos configuráveis ou gráficos complexos podem pedir outra abordagem (navegador sem interface) em novo ADR.
