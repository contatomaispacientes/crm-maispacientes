# Decisões de arquitetura (ADRs)

Formato curto: contexto → decisão → consequências. Um ADR aceito só muda por outro ADR que o substitua.

| ADR | Título | Status |
| --- | --- | --- |
| [001](ADR-001-monorepo-stack.md) | Monorepo pnpm com NestJS, React e pacote shared | Aceito |
| [002](ADR-002-tenancy-rls.md) | Tenancy agência → sub-contas com RLS no Postgres | Aceito |
| [003](ADR-003-rate-limit.md) | Rate limit de entrada com @nestjs/throttler e Redis | Aceito |
| [004](ADR-004-sql-injection.md) | Política contra SQL injection | Aceito |
| [005](ADR-005-processos-api-worker-scheduler.md) | Uma imagem, três processos: api, worker e scheduler | Aceito |
| [006](ADR-006-storage-r2.md) | Mídia no Cloudflare R2 com upload direto; MinIO em dev | Aceito (dev alterado pelo 013; produção provisoriamente pelo 016) |
| [007](ADR-007-deploy-vps.md) | Produção em VPS única com Docker Compose e Caddy | Aceito (VPS alterada pelo 010) |
| [008](ADR-008-frontend-react.md) | Frontend em React + Vite + shadcn/ui | Aceito |
| [009](ADR-009-timescale-adiado.md) | TimescaleDB adiado até a spec de métricas | Aceito (fechado pelo 023) |
| [010](ADR-010-vps-compartilhada.md) | VPS compartilhada com o SisteminhaFinanceiro e proxy de borda único | Aceito |
| [011](ADR-011-dependencias-da-fundacao.md) | Dependências da fundação além da base do Financeiro | Aceito |
| [012](ADR-012-versoes-fixadas.md) | Versões fixadas e exceções à "última estável" (TypeScript 6) | Aceito |
| [013](ADR-013-rustfs-em-dev.md) | RustFS no lugar do MinIO como storage S3 de dev e testes | Aceito |
| [014](ADR-014-dependencias-do-web.md) | Dependências do web além do `stack.md` | Aceito |
| [015](ADR-015-autocannon-teste-de-carga.md) | autocannon para o teste de carga local | Aceito |
| [016](ADR-016-rustfs-provisorio-em-producao.md) | RustFS na VPS como storage de mídia provisório em produção | Aceito |
| [017](ADR-017-conexoes-oauth.md) | Conexões OAuth: redirecionamento, reivindicação na agência, convite autocontido, revogação restrita | Aceito (spec 01) |
| [018](ADR-018-fk-composta-com-location-id.md) | FK composta com `location_id` entre tabelas de tenant | Aceito (spec 01) |
| [019](ADR-019-instagram-unified-login.md) | Instagram sem Página pelo Unified Login da Meta | Aceito (spec 01) |
| [020](ADR-020-motor-banco-como-fonte.md) | Motor de agendamento: banco como fonte, reserva condicional e verificação antes de repetir | Aceito (spec 02) |
| [021](ADR-021-medicao-de-midia-sem-ffprobe.md) | Medir largura, altura e duração da mídia sem ffprobe | Aceito (spec 02) |
| [022](ADR-022-calendario-proprio-com-dnd-kit.md) | Calendário próprio com `@dnd-kit/core` para arrastar | Aceito (spec 03) |
| [023](ADR-023-metricas-em-tabelas-comuns.md) | Métricas em tabelas comuns do Postgres, sem TimescaleDB nem partição | Aceito (spec 04) |
| [024](ADR-024-recorrencia-materializada-e-csv-sem-biblioteca.md) | Recorrência materializada com post-modelo oculto; CSV e regra de repetição sem biblioteca | Aceito (spec 06) |
| [025](ADR-025-pdf-com-pdfkit.md) | Relatório mensal em PDF com `pdfkit`; CSV de exportação sem biblioteca | Aceito (spec 07) |
| [026](ADR-026-aprovacao-como-trava-no-envio.md) | Aprovação como trava no envio, não no agendamento | Aceito (spec 08) |
| [027](ADR-027-fila-evergreen-materializada.md) | Fila evergreen materializada, reaproveitando o post-modelo oculto e `is_series_template` | Aceito (spec 11) |
| [028](ADR-028-origem-deduzida-e-marcacoes-fora-da-versao.md) | Origem do post deduzida das colunas; categoria e tags como marcação fora da versão | Aceito (spec 12) |
| [029](ADR-029-alertas-por-varredura-diaria-sem-estado.md) | Alertas por varredura diária no fuso da sub-conta, sem estado gravado, com dedupe por período | Aceito (spec 13) |
| [030](ADR-030-conector-mcp.md) | Conector MCP com servidor de autorização próprio, sem estado, conexão única da agência e SDK oficial | Aceito (spec 14) |
| [031](ADR-031-post-nativo-como-post-comum.md) | Post nativo como post comum, com a marca `posts.native` | Aceito (spec 15) |
