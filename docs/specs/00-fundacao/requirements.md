    # 00 — Fundação · Requisitos

> Status: **Implementado** · Prefixo: `FND` · Depende de: — · Marco: M1 (Fase 1 da referência, seção 10.4 + 11.13)

## Contexto

Base técnica de todo o produto: monorepo, processos api/worker/scheduler, tenancy agência → sub-contas com isolamento no banco, autenticação com 2 etapas, papéis, biblioteca de mídia, casca do front e infraestrutura de produção na VPS. Atende principalmente **O3** (operar muitos clientes com segurança) e prepara **O1** (processos e saúde do scheduler).

## Fora de escopo

- Conexões com redes sociais, posts, calendário, métricas (specs 01 a 05).
- Pastas, edição, transcode e miniaturas de vídeo na biblioteca de mídia (spec do composer).
- Signup público, várias agências, white-label, cobrança.
- Login social e recuperação de senha por e-mail (v1: OWNER/ADMIN reenvia convite ou redefine).
- i18n além de pt-BR; feature flags.

## Requisitos

### FND-01 — Ambiente de desenvolvimento reproduzível

**História:** Como desenvolvedor, quero subir tudo com poucos comandos, para começar a trabalhar em minutos.

- FND-01.1 — O repositório DEVE ter os workspaces `apps/server`, `apps/web` e `packages/shared` gerenciados por pnpm.
- FND-01.2 — O Compose de dev DEVE subir PostgreSQL, Redis, um storage compatível com S3 (RustFS, ADR-013) e Mailpit com volumes nomeados.
- FND-01.3 — `pnpm dev` DEVE iniciar web, api, worker e scheduler com recarga automática.
- FND-01.4 — SE uma variável de ambiente obrigatória faltar ou for inválida, ENTÃO o processo NÃO DEVE iniciar e DEVE listar as variáveis com problema (sem mostrar os valores).
- FND-01.5 — `pnpm db:seed` DEVE criar a agência, um usuário OWNER, duas sub-contas de exemplo e usuários de exemplo com cada papel. ONDE `NODE_ENV=production`, DEVE criar somente a agência e o OWNER.

### FND-02 — Autenticação

**História:** Como usuário da agência, quero entrar com e-mail e senha, para acessar só o que meu papel permite.

- FND-02.1 — QUANDO credenciais válidas forem enviadas a `POST /auth/login`, o sistema DEVE devolver access token (15 min) e definir refresh token (7 dias) em cookie `httpOnly`, `secure`, `sameSite=strict`, restrito ao caminho de auth.
- FND-02.2 — SE as credenciais forem inválidas, o usuário estiver inativo ou ainda não tiver aceitado o convite, ENTÃO o sistema DEVE responder 401 `INVALID_CREDENTIALS` sem revelar qual dos casos ocorreu.
- FND-02.3 — QUANDO `POST /auth/refresh` receber um refresh válido, o sistema DEVE emitir um novo par e revogar o refresh usado (rotação).
- FND-02.4 — SE um refresh já revogado for reutilizado, ENTÃO o sistema DEVE revogar todos os refresh do usuário e registrar `auth.refresh_reuse` na auditoria.
- FND-02.5 — SE houver 10 falhas de login para o mesmo e-mail em 15 min, ENTÃO o sistema DEVE bloquear novas tentativas para esse e-mail por 15 min (`ACCOUNT_LOCKED`), exista a conta ou não.
- FND-02.6 — Toda rota DEVE exigir autenticação, exceto as marcadas como públicas (login, refresh, aceite de convite, health).
- FND-02.7 — QUANDO o usuário sair, o sistema DEVE revogar o refresh atual e limpar o cookie.
- FND-02.8 — QUANDO um usuário for desativado ou tiver o papel alterado, o sistema DEVE revogar todos os refresh dele.

### FND-03 — Verificação em duas etapas (TOTP)

**História:** Como dono da agência, quero que contas com acesso a todos os clientes exijam um segundo fator, para que uma senha vazada não exponha as redes dos clientes.

- FND-03.1 — O usuário DEVE poder ativar a verificação em 2 etapas com um app autenticador (QR code + código de confirmação) e desativá-la informando um código válido.
- FND-03.2 — ENQUANTO a verificação estiver ativa, o login DEVE exigir um código TOTP válido depois da senha (`TOTP_REQUIRED`, `TOTP_INVALID`).
- FND-03.3 — SE um usuário OWNER ou ADMIN sem 2 etapas ativas fizer login, ENTÃO o sistema DEVE permitir apenas a configuração das 2 etapas até que ela seja concluída (`TOTP_SETUP_REQUIRED`).
- FND-03.4 — O sistema NÃO DEVE aceitar o mesmo código TOTP duas vezes.
- FND-03.5 — O segredo TOTP DEVE ser guardado cifrado (AES-256-GCM).
- FND-03.6 — Um OWNER DEVE poder redefinir as 2 etapas de outro usuário, com registro na auditoria.
- FND-03.7 — SE um código TOTP errado ou reusado for enviado (login, ativação ou desativação), ENTÃO o sistema DEVE contar a falha no bloqueio do FND-02.5. ENQUANTO as 2 etapas estiverem ativas, o contador só DEVE zerar quando o login se completar, não na senha certa.

### FND-04 — Sub-contas

**História:** Como OWNER ou ADMIN, quero cadastrar cada cliente como uma sub-conta, para manter os dados de cada um separados.

- FND-04.1 — OWNER e ADMIN DEVEM poder criar, renomear, alterar o fuso horário e arquivar/reativar sub-contas.
- FND-04.2 — O nome DEVE ter de 2 a 120 caracteres e ser único entre as sub-contas ativas da agência (`LOCATION_NAME_TAKEN`).
- FND-04.3 — O fuso horário DEVE ser um identificador IANA válido; padrão `America/Sao_Paulo`.
- FND-04.4 — Sub-contas arquivadas NÃO DEVEM aparecer no seletor nem aceitar escrita (`LOCATION_ARCHIVED`), mas seus dados DEVEM ser mantidos.
- FND-04.5 — QUANDO um usuário listar sub-contas, o sistema DEVE retornar só as que ele pode acessar (todas para OWNER/ADMIN; as vinculadas para MEMBER).

### FND-05 — Usuários, convites e papéis

**História:** Como OWNER ou ADMIN, quero convidar a equipe e definir o que cada um pode fazer em cada cliente, para controlar quem publica e quem só lê.

- FND-05.1 — QUANDO OWNER/ADMIN convidar um e-mail com um papel de agência, o sistema DEVE criar o usuário pendente e enviar um e-mail com link de uso único válido por 72 h.
- FND-05.2 — QUANDO o convidado abrir um link válido e definir uma senha que atenda à política, o sistema DEVE ativar a conta e invalidar o link.
- FND-05.3 — SE o link estiver expirado, já usado ou for inválido, ENTÃO o sistema DEVE responder `INVITE_INVALID` sem diferenciar os casos.
- FND-05.4 — OWNER/ADMIN DEVEM poder reenviar o convite (o anterior é invalidado), alterar papel, desativar e reativar usuários.
- FND-05.5 — OWNER/ADMIN DEVEM poder vincular um MEMBER a uma sub-conta com papel `MANAGER`, `EDITOR` ou `VIEWER`, alterar esse papel e remover o vínculo.
- FND-05.6 — O sistema DEVE aplicar a matriz de permissões do design, compartilhada entre API e front.
- FND-05.7 — SE um usuário tentar uma ação fora do seu papel, ENTÃO o sistema DEVE responder 403 `FORBIDDEN`.
- FND-05.8 — O sistema NÃO DEVE permitir remover, rebaixar ou desativar o último OWNER ativo (`LAST_OWNER`).
- FND-05.9 — Somente um OWNER DEVE poder criar ou promover outro OWNER.
- FND-05.10 — A senha DEVE ter no mínimo 12 caracteres e NÃO DEVE conter o e-mail do usuário.

### FND-06 — Isolamento entre sub-contas

**História:** Como dono da agência, quero a garantia de que um cliente nunca vê dados de outro, mesmo se houver um erro no código.

- FND-06.1 — Toda rota de dados de cliente DEVE carregar a sub-conta na URL (`/api/v1/locations/:locationId/...`).
- FND-06.2 — SE o usuário não tiver acesso à sub-conta da URL, ou ela não existir, ENTÃO o sistema DEVE responder 404 `LOCATION_NOT_FOUND`.
- FND-06.3 — SE um recurso pertencer a outra sub-conta, ENTÃO o sistema DEVE responder 404, como se não existisse.
- FND-06.4 — O banco DEVE aplicar Row-Level Security em toda tabela com dados de sub-conta, de forma que uma consulta sem sub-conta no contexto não retorne nenhuma linha.
- FND-06.5 — Todo job enfileirado com dados de cliente DEVE carregar a sub-conta e ser processado com o isolamento dela.
- FND-06.6 — O acesso ao banco sem isolamento DEVE ficar restrito ao processo scheduler, imposto por regra de lint.
- FND-06.7 — Para cada rota com sub-conta, DEVE existir teste automatizado em que um usuário da sub-conta A tenta ler e escrever recursos da sub-conta B e recebe 404.

### FND-07 — Rate limit

**História:** Como dono da agência, quero limitar tentativas e excesso de requisições, para evitar força bruta e abuso.

- FND-07.1 — O sistema DEVE aplicar os limites de entrada: anônimo 60/min por IP; autenticado 300/min por usuário; login, refresh e TOTP 5/min por IP + e-mail; aceite de convite 5/15 min por IP + token; URL de upload 60/min por usuário + sub-conta.
- FND-07.2 — SE um limite for excedido, ENTÃO o sistema DEVE responder 429 `RATE_LIMITED` com cabeçalho `Retry-After` e registrar o evento no log sem dados pessoais.
- FND-07.3 — Os contadores DEVEM ser compartilhados entre réplicas da api (Redis).
- FND-07.4 — SE o armazenamento dos contadores estiver indisponível, ENTÃO as rotas de autenticação DEVEM responder 503 em vez de ficarem sem limite.
- FND-07.5 — O proxy DEVE recusar corpos de requisição à api acima de 1 MB (`413`).

### FND-08 — Validação de entrada e proteção contra SQL injection

**História:** Como dono da agência, quero que nenhuma entrada do usuário consiga alterar consultas ao banco.

- FND-08.1 — Toda entrada (parâmetros, query e corpo) DEVE ser validada por schema que rejeita campos desconhecidos (400 `VALIDATION_ERROR` com os campos inválidos).
- FND-08.2 — Ordenação, filtros e qualquer nome de campo vindo do cliente DEVEM ser aceitos apenas de uma lista fechada.
- FND-08.3 — O código NÃO DEVE usar APIs de SQL não parametrizado; o CI DEVE falhar se elas aparecerem.
- FND-08.4 — QUANDO payloads de injeção forem enviados em busca, filtros e parâmetros de rota, o sistema DEVE responder 400 ou tratá-los como texto literal, sem erro de banco.
- FND-08.5 — O usuário de banco da aplicação NÃO DEVE ter permissão de alterar a estrutura do banco.

### FND-09 — Biblioteca de mídia

**História:** Como EDITOR, quero subir imagens e vídeos para a sub-conta do cliente, para usá-los nos posts.

- FND-09.1 — QUANDO um usuário com permissão pedir upload informando nome, tipo e tamanho, o sistema DEVE responder com uma URL pré-assinada de envio válida por 15 min, para uma chave gerada pelo servidor.
- FND-09.2 — SE o tipo não estiver na lista permitida (imagens JPEG/PNG/WebP, vídeos MP4/MOV, PDF) ou o tamanho exceder o limite do tipo (imagem 30 MB, vídeo 1 GB, PDF 100 MB), ENTÃO o sistema DEVE recusar (`MEDIA_TYPE_NOT_ALLOWED`, `MEDIA_TOO_LARGE`).
- FND-09.3 — QUANDO o envio for confirmado, o sistema DEVE verificar no storage que o objeto existe com o tamanho e o tipo declarados antes de marcá-lo como pronto; SE não conferir, ENTÃO DEVE recusar (`MEDIA_UPLOAD_MISMATCH`) e apagar o objeto.
- FND-09.4 — O usuário DEVE poder listar a mídia da sub-conta (mais recentes primeiro, paginada, filtro por tipo, busca por nome) e excluir itens.
- FND-09.5 — O sistema DEVE remover diariamente uploads não confirmados há mais de 24 h.
- FND-09.6 — Os arquivos DEVEM ser acessíveis por URL pública do bucket de mídia (necessária para as redes sociais) com nomes não adivinháveis.

### FND-10 — Auditoria

- FND-10.1 — O sistema DEVE registrar: login com sucesso e falha, logout, reuso de refresh, ativação e redefinição de 2 etapas, criação/alteração/arquivamento de sub-contas, convites, mudanças de papel e vínculo, ativação/desativação de usuários, upload e exclusão de mídia. Falha de login com e-mail que não tem conta NÃO entra na auditoria (não há agência a quem atribuir): vai só para o log da aplicação, sem o e-mail.
- FND-10.2 — OWNER/ADMIN DEVEM poder consultar a auditoria filtrando por sub-conta, usuário, ação e período.
- FND-10.3 — Os registros NÃO DEVEM conter senhas, tokens, segredos TOTP nem IP em claro.

### FND-11 — Casca do front

- FND-11.1 — O web DEVE ter as telas de login, código TOTP, configuração de 2 etapas e aceite de convite.
- FND-11.2 — O layout DEVE ter menu lateral com seletor de sub-conta (com busca) e ser utilizável até 375 px de largura.
- FND-11.3 — As rotas de cliente DEVEM carregar a sub-conta na URL (`/l/:locationId/...`); trocar de sub-conta DEVE manter a mesma seção quando ela existir.
- FND-11.4 — QUANDO o access token expirar, o web DEVE renová-lo sem interromper o usuário; SE a renovação falhar, ENTÃO DEVE voltar ao login preservando a rota de destino.
- FND-11.5 — Itens de menu e botões DEVEM respeitar a matriz de permissões.
- FND-11.6 — Toda tela de lista DEVE ter estados de vazio, carregando e erro com ação de tentar de novo.
- FND-11.7 — O web DEVE ter as telas: Sub-contas, Usuários, Auditoria (área da agência); Mídia e Configurações da sub-conta (nome, fuso, membros).
- FND-11.8 — Toda a interface DEVE estar em pt-BR, sem chaves de tradução cruas, com rótulos acessíveis e navegação por teclado.

### FND-12 — Processos e saúde

- FND-12.1 — O mesmo build DEVE iniciar como api, worker ou scheduler conforme o comando.
- FND-12.2 — `GET /health` DEVE informar o estado do banco e do Redis; `GET /health/scheduler` DEVE falhar se o último ciclo do scheduler tiver mais de 2 min.
- FND-12.3 — O scheduler DEVE rodar como instância única e registrar um heartbeat a cada ciclo de no máximo 30 s.

### FND-13 — Qualidade e observabilidade

- FND-13.1 — O CI DEVE rodar lint, typecheck, testes unitários e de integração (com Postgres e Redis reais) e build a cada push e PR.
- FND-13.2 — A API DEVE expor documentação OpenAPI em `/api/docs` fora de produção.
- FND-13.3 — Os logs DEVEM ser JSON com `requestId`, `locationId` e `userId`, e NÃO DEVEM conter senhas, tokens, segredos nem e-mails completos.
- FND-13.4 — Erros não tratados no front e no back DEVEM ser enviados ao Sentry (quando configurado).

### FND-14 — Produção

- FND-14.1 — O sistema DEVE ter Dockerfile de produção e um Compose com caddy, api, worker, scheduler, postgres, redis, uptime-kuma e, enquanto a mídia não for para o R2, o storage de mídia RustFS servido pelo Caddy (ADR-016), em que postgres, redis e o storage não expõem portas.
- FND-14.2 — O deploy DEVE rodar pelo CI: build da imagem, publicação no registro, migrations e atualização dos serviços na VPS, com rollback documentado para a versão anterior.
- FND-14.3 — DEVE haver backup diário do Postgres com retenção de 30 dias e procedimento de restauração testado e documentado. Com a conta Cloudflare, a cópia vai para o R2; até lá, fica no volume local, coberta pelo snapshot semanal da VPS (ADR-016).
- FND-14.4 — O monitoramento DEVE alertar quando `/health` ou `/health/scheduler` falhar ou o disco passar de 80%.
- FND-14.5 — A VPS DEVE seguir o checklist de hardening (SSH só por chave, firewall só 22/80/443, fail2ban, atualizações automáticas, swap).

## Requisitos não funcionais

- FND-NF1 — p95 das rotas de leitura < 300 ms com 50 sub-contas e 100 mil assets.
- FND-NF2 — Senhas com argon2id; nenhum segredo versionado (`.env` no `.gitignore`, `.env.example` versionado).
- FND-NF3 — Segredos de aplicação (TOTP e, nas próximas specs, tokens OAuth) cifrados com AES-256-GCM e chave fora do banco.
- FND-NF4 — HTTPS obrigatório; HSTS; CORS só para a origem do app; cabeçalhos de segurança (helmet).
- FND-NF5 — Bloqueio por tentativas e contadores de rate limit sobrevivem a reinício da api.
- FND-NF6 — Interface acessível: contraste AA, foco visível, navegação por teclado nas telas da fundação.

## Perguntas em aberto

- [x] Domínio do app — ainda não existe. Primeiro o MVP roda e é testado localmente; o subdomínio é criado antes da tarefa de produção (FND-14).
- [x] VPS — a mesma do SisteminhaFinanceiro (ADR-010).
- [x] Repositório — no GitHub da empresa.
- [x] E-mail transacional — SMTP da Hostinger, criado junto com o subdomínio. Até lá, Mailpit em dev.
- [x] Conta Cloudflare para o R2 — ainda não criada. Adiada: a produção começa com RustFS na VPS e backup local + snapshot (ADR-016); volta ao R2 pelos gatilhos do ADR.
- [x] Limite de vídeo — 1 GB é suficiente (constante no `shared`).
- [ ] Limite do `refresh` (FND-07.1) — decidir antes da tarefa 18 (telas de autenticação). O requisito diz 5/min por IP + e-mail, mas o `refresh` não envia e-mail e, em geral, não tem sessão válida; pelo design (Regra 6) o limite fica **5/min só por IP**. Com a equipe da agência na mesma internet, poucas pessoas abrindo ou recarregando o app juntas já receberiam 429. Recomendação (tarefa 8): contar o `auth` do `refresh` pelo HMAC do cookie de refresh; como cookies inventados criariam contadores novos, manter o teto por IP (o `anonymous`, 60/min, já se soma) e testar que ele segura esse caso. Considerar que o `anonymous` também é compartilhado pelo mesmo IP. Se aprovada, atualizar FND-07.1, a Regra 6 do design e `rate-limits.ts`.

## Changelog

| Data | Mudança |
| --- | --- |
| 30/11/2026 | Versão inicial a partir do design aprovado no brainstorming. |
| 30/11/2026 | Aprovado. Perguntas respondidas: MVP local primeiro (FND-14 fica para quando houver subdomínio), VPS compartilhada com o SisteminhaFinanceiro, repositório da empresa, SMTP da Hostinger, vídeo até 1 GB confirmado; conta Cloudflare ainda pendente. |
| 30/11/2026 | FND-01.2: MinIO trocado por RustFS (a imagem `minio/minio` saiu do Docker Hub; ADR-013), aprovado por Gabriel durante a tarefa 4. |
| 30/11/2026 | FND-01.5: em produção o seed cria só a agência e o OWNER (usuários de exemplo teriam login conhecido na internet), aprovado por Gabriel durante a tarefa 6. |
| 01/12/2026 | Nova pergunta em aberto sobre o limite do `refresh` (risco visto na tarefa 8). Nenhum requisito mudou. |
| 01/12/2026 | Tarefa 9: criado o FND-03.7. Sem ele, quem tivesse a senha tentaria códigos TOTP freado só pelo limite por IP (com 100 IPs, invasão quase certa em um dia). A regra existia no Financeiro e se perdeu no porte. Aprovado pelo dono. |
| 07/12/2026 | ADR-016: FND-14.1 inclui o RustFS como storage de mídia provisório em produção; FND-14.3 aceita o backup local + snapshot semanal da VPS enquanto não houver R2. Aprovado pelo dono. |
| 01/12/2026 | Tarefa 10: FND-10.1 passa a dizer que falha de login com e-mail sem conta fica só no log da aplicação (toda linha de `audit_logs` tem agência). Aprovado pelo dono. |
