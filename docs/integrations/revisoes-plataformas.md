# Fase 0 — Revisões das plataformas (checklist)

> Caminho crítico do projeto: sem App Review aprovado, Meta, TikTok e LinkedIn Pages não publicam para contas de terceiros em produção. Comece agora, em paralelo com a spec 00. Detalhes de escopos na seção 3.2 de `docs/reference/spec-gestao-marketing-crm.md`.
> **Peça os escopos de insights junto com os de publicação**: uma segunda revisão só para métricas atrasa a spec 04.
> Confirme cada escopo na documentação vigente antes de enviar: as plataformas mudam nomes e regras com frequência.

## Pré-requisitos comuns

- [ ] Domínio do app com HTTPS (as revisões abrem a URL)
- [ ] Política de privacidade pública (inclui exclusão de dados e LGPD)
- [ ] Termos de uso públicos
- [ ] URL de callback de exclusão de dados (exigência da Meta)
- [ ] Ícone do app e descrição
- [ ] Conta de teste em cada rede para gravar os screencasts

## Meta (Facebook, Instagram, Threads)

- [ ] Business Manager da agência com **Business Verification** (CNPJ, documentos)
- [ ] App do tipo Business criado, dono: o portfólio empresarial da agência
- [ ] Login do Facebook para Empresas com duas configurações (ADR-019): **token de usuário** com os escopos de Página e Instagram vinculado (`META_FACEBOOK_CONFIG_ID`) e **Instagram Login Compatible**, token de usuário de sistema **sem expiração**, com `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights` e `instagram_manage_comments` (`META_INSTAGRAM_CONFIG_ID`; a de token de usuário também lista `instagram_manage_comments` e `pages_manage_engagement`, para o primeiro comentário da spec 03). Callbacks: `APP_URL/api/v1/oauth/meta-facebook/callback` e `.../meta-instagram/callback`
- [ ] Advanced Access de `public_profile` e dos escopos acima (sem ele, só quem tem papel no app conecta)
- [ ] Escopos: `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `read_insights`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`, `pages_manage_engagement`, `business_management`
- [ ] Screencast por escopo, mostrando o fluxo exato no app
- [ ] App Review enviado
- [ ] Threads (`threads_basic`, `threads_content_publish`): depois do MVP

## TikTok

- [ ] App no TikTok for Developers com Login Kit + Content Posting API (Direct Post)
- [ ] Escopos: `user.info.basic`, `video.publish`, `video.list`, mais os de estatísticas disponíveis
- [ ] UI do composer com as opções obrigatórias (privacidade, comentário/dueto/stitch, disclosure de conteúdo de marca): o audit exige ver isso
- [ ] **Audit** solicitado (sem ele, os posts só saem como privados)

## Google (YouTube; depois Google Business Profile)

- [ ] Projeto no Google Cloud, tela de consentimento OAuth
- [ ] YouTube Data API v3: `youtube.upload`, `youtube.readonly`; YouTube Analytics API para métricas
- [ ] Verificação OAuth (escopos sensíveis)
- [ ] Pedido de aumento de **cota diária** (um upload consome muito): o upload custa 1.600 unidades e a cota padrão é 10.000 por dia, ≈ 6 vídeos por dia para a agência inteira (spec 02, Regra 13). Pedir pelo formulário de auditoria e extensão de cota da YouTube API, com a estimativa de vídeos por dia dos clientes. A auditoria também tira o bloqueio de vídeos privados de projetos não verificados.
- [ ] GBP (depois do MVP): formulário de acesso à Business Profile API, escopo `business.manage`

## LinkedIn (depois do MVP)

- [ ] App na LinkedIn Developer Platform
- [ ] Perfil: `w_member_social`
- [ ] Páginas: solicitação do **Community Management API** (`w_organization_social`, `r_organization_social`)

## Acompanhamento

| Plataforma | Enviado em | Situação | Observações |
| --- | --- | --- | --- |
| Meta | | | |
| TikTok | | | |
| Google / YouTube | | | |
