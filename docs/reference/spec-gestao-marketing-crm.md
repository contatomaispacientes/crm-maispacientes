# Mapeamento e Spec — Módulo de Gestão de Marketing (referência: CRM Macro / "Mais Pacientes")

> Documento gerado a partir da navegação no CRM em uso (`app.crmmacro.com.br`) em 30/11/2026, na sub-conta "Sistemateasy Tecnologia".
> O CRM é um **white-label do HighLevel (LeadConnector)**. Os domínios de API (`backend.leadconnectorhq.com`, `services.leadconnectorhq.com`), o manifesto de micro-frontends e os nomes dos apps confirmam isso.
>
> **Legenda de confiabilidade**
> - ✅ **Observado**: visto na tela ou na rede durante o mapeamento.
> - 🔎 **Inferido**: deduzido do código carregado, das URLs ou do comportamento.
> - 📚 **Referência**: comportamento conhecido do HighLevel, não visto diretamente neste mapeamento.
>
> **🎯 Foco do produto:** os diferenciais do projeto são **Agendamento de posts** e **Estatísticas/métricas**. A spec aprofundada desses dois pilares está na **seção 10**, junto com o roadmap priorizado (10.4). A **seção 11** descreve a infraestrutura enxuta numa VPS única (Docker Compose). As demais seções servem de contexto e de backlog.

---

## 1. Hierarquia da plataforma (o fluxo pedido)

```
Painel Principal (Agência / "Company")
 └── Seletor de Tenant (Sub-conta / "Location")         ← switcher no topo da sidebar
      └── Marketing  (/v2/location/{locationId}/marketing/...)
           ├── Planejador Social      /social-planner
           ├── E-mails                /emails/{statistics|scheduled|templates|settings}
           ├── Trechos (Snippets)     /templates
           ├── Temporizadores         /countdown-timer
           ├── Links de acionamento   /trigger-links
           ├── Affiliate Manager      /affiliate-manager/{dashboard|campaigns|affiliates|payouts|media|settings}
           ├── Brand Boards           /brand-boards
           └── Gerenciador de anúncios /ad-manager/home
```

**Pontos-chave do modelo multi-tenant (✅/🔎):**
- Toda rota carrega o `locationId` no path. O tenant é **escopo de URL**, não só de sessão. Assim dá para ter várias abas abertas em tenants diferentes.
- As chamadas de API levam `companyId` + `locationId` + `userId` (vistos como query params nas rotas de notificação).
- Conexões de redes sociais, remetentes de e-mail, templates, snippets etc. pertencem à **Location**. A agência só define branding (white-label), permissões e planos (`/feature-permissions/agencies`, `/oauth/whitelabel`, `/saas-billing-v2/billing-config`).
- Permissões por feature são verificadas por location (`/labs/feature-flags`, `/feature-permissions/...`).

---

## 2. Módulos de Marketing — mapeamento detalhado

### 2.1 Planejador Social (Social Planner) — o núcleo

**Estado sem conexões (✅):** a tela de onboarding tem:
- **Principais redes:** Facebook, Instagram, LinkedIn, TikTok, YouTube.
- **Também disponível:** Pinterest, Threads, Bluesky, GBP (Google Business Profile), Community (comunidades internas da própria plataforma).
- Cada rede tem um botão **"+ Conectar"** que dispara o OAuth.
- **"Enviar convite de conexão social"**: gera um **link seguro protegido por senha** para o *cliente final* conectar as próprias contas, sem dar login do CRM. Opções:
  - Senha **gerada automaticamente** ou **personalizada**.
  - Checkbox: permitir que o usuário convidado adicione/gerencie contas até o convite expirar.
- Os cards de features prometem:
  1. **Agendamento em massa via CSV** (20+ posts de uma vez).
  2. **Fila permanente por categoria** (evergreen: biblioteca que se recicla).
  3. **Publicação recorrente** (ex.: "9h · terça e quinta").
  4. **Auto-post a partir de feed RSS**.

**Monitoramento de saúde das conexões (✅ rede):** a cada carregamento de página, o front consulta:
```
GET /reporting/notification/leadgen/social-planner/integration-status?platform={facebook&type=page | instagram | linkedin&type=page | linkedin&type=profile | tiktok | youtube | pinterest | threads | bluesky | google}
```
Isso alimenta banners como "Sua conexão com X expirou, reconecte". **Copie esse padrão:** um endpoint de status por plataforma e um banner global.

**Funcionalidades com contas conectadas (📚):**
| Área | Funcionalidades |
|---|---|
| **Composer de post** | Um post para várias contas; **personalização por rede** (texto, mídia e link diferentes por plataforma); preview por rede; emojis; hashtags; **primeiro comentário** (IG/FB/LinkedIn); menção; encurtador/UTM; geração de texto e imagem com IA; mídia da Mídia Drive, upload, Canva, Google Drive/Photos |
| **Tipos de post** | FB: post, Reels, Stories · IG: feed, carrossel, Reels, Stories · YouTube: vídeo/Shorts (título, descrição, privacidade, tags) · TikTok: vídeo/foto (privacidade, permitir duet/stitch/comentários, declaração de conteúdo de marca) · GBP: Update, Oferta (cupom e validade), Evento, CTA · Pinterest: board, link de destino · LinkedIn: página/perfil, documento/PDF |
| **Agendamento** | Publicar agora / agendar / rascunho; fuso da location; recorrência; filas por categoria com horários-slot; CSV em massa (com validação linha a linha e tela de revisão) |
| **Visões** | Calendário (mês/semana/dia, drag-and-drop para reagendar), Lista com filtros (status: agendado, publicado, falhou, rascunho, em aprovação; conta; categoria; tag; autor) |
| **Workflow de aprovação** | Post vai para "em revisão", aprovador notificado, aprova/rejeita com comentário |
| **Categorias & tags** | Organizam a fila evergreen e os relatórios |
| **Estatísticas** | Por conta e por post: alcance, impressões, engajamento, seguidores, curtidas, comentários, compartilhamentos, cliques; comparação de períodos |
| **Integração com CRM** | Gatilhos de Automação (ex.: "comentário no post" ou "DM" geram contato/oportunidade); DMs/comentários caem em **Conversas** (inbox unificada) |
| **Configurações** | Contas conectadas (reconectar/remover), fuso, horários padrão da fila, aprovações, notificações, usuários com acesso |

### 2.1.1 Planejador Social com contas conectadas (✅ observado na sub-conta "Mais Pacientes")

> A sub-conta tem 6 contas conectadas (Instagram, Facebook, TikTok, YouTube…) e 542 posts no período. Navegação somente leitura: nada foi salvo nem publicado.

**Barra de abas interna (✅):** `Planejador` · `Conteúdo` · `Comentários` · `Estatísticas` · `Inteligência Social (BETA)` · `Configurações`.
No cabeçalho direito ficam os botões **"+ Redes sociais"** (modal de conexão) e **"Nova publicação"** (menu).

#### a) Planejador (`/social-planner/planner?tab=post-list|calendar&fromDate&toDate&filters&page`)
- **Visão Lista:** colunas Legenda, Mídia (miniatura com "+N" quando há várias mídias), Status, Tipo (origem, ex.: "Compositor de publicação"), Data/hora e Mídia social (avatares das contas, "+1"). Ações por linha (⋮), seleção em massa, paginação (10/página), busca por legenda (mín. 3 caracteres), **intervalo de datas** e **filtro rápido por contas** (avatares).
- **Visão Calendário:** mês ou semana, navegação ‹ › e "Hoje". Cada dia mostra cards com hora, trecho da legenda, preview da mídia, ícone da conta, badge de status (Publicado / Rascunho / Programado), **métricas inline** (curtidas, comentários, compartilhamentos) e "Veja mais N" quando o dia tem muitos posts.
- **Painel de Filtros (drawer lateral):**
  - *Tipo de conteúdo (origem):* Compositor de publicação · Carregamento de CSV · Publicação recorrente · Avaliar publicação (post de review) · Publicação RSS · Biblioteca de modelos · Fila de categoria · **Publicação nativa** (post feito direto na rede e sincronizado).
  - *Status:* Publicado · Falhou · Programado · Rascunho · Em revisão · Pendente.
  - *Status da aprovação:* Aprovado · Rejeitado.
  - *Criado por*, *Aprovador*, *Categorias*.
  - **"Salvar como nova visualização"** (views salvas, endpoint `/social-media-posting/filters/list`), "Redefinir padrões", "Aplicar".
  - Seletor "Filtrar visualizações: Todos/…" no topo.
- O filtro inteiro é **serializado na URL** (`filters=...`), o que permite compartilhar e voltar ao mesmo estado. Replique isso.

#### b) Menu "Nova publicação"
`Criar nova publicação` · `Carregar CSV` · `Modelos de Planejador Social` · `Publicações RSS` · `Publicar avaliações` (transforma reviews do Google em imagem/post) · `Fila de categoria`.

#### c) Composer (`/social-planner/post`) — tela cheia, duas colunas
- **"Publicar em":** dropdown multi-seleção de contas com busca, "Selecionar tudo"/"Limpar", **"Criar novo grupo"** (grupos de contas) e "Adicionar nova rede social".
- **Toggle "Personalize para cada canal":** ao ligar, aparecem **abas por rede** (ícone IG, TikTok…) e cada uma tem legenda, mídia e primeiro comentário próprios.
- **Editor de legenda** com **limite de caracteres dinâmico** (2.200 com IG/TikTok; o menor entre os canais selecionados). Barra de ferramentas: negrito, itálico (Unicode), emoji, imagem, arquivo/documento, vídeo, hashtag, valores personalizados/tags, link (encurtador), menção e IA.
- **"Comentário de acompanhamento"** (primeiro comentário), com limite próprio (1.200 → 2.200 por canal) e indicação de em quais contas será publicado.
- **Opções avançadas:** Categoria social (com "+" para criar inline) e **Tags sociais**.
- **Opções por plataforma** (blocos recolhíveis que aparecem conforme as contas escolhidas):
  - *Instagram:* publicar como **Feed / Reel / Story**; **Convidar colaboradores** (collab posts por @username).
  - *TikTok:* "Quem pode assistir" (Todo mundo…), permitir **Comentário / Dueto / Costurar (Stitch)**, toggle **"Divulgar o conteúdo do vídeo"** (disclosure de conteúdo de marca, exigência do TikTok).
  - (FB, LinkedIn, YouTube, GBP, Pinterest seguem o mesmo padrão: um bloco por rede.)
- **Pré-visualização à direita** com abas "Todos" + uma por rede, renderizando um **mock fiel** de cada plataforma (card do IG, tela vertical do TikTok etc.).
- **Rodapé:** "Salvar para mais tarde" (rascunho) e botão **Publicar** com dropdown:
  1. **Publicar agora**
  2. **Agendar publicação**
  3. **Enviar postagem para aprovação**
  4. **Agendar publicações recorrentes**
  5. **Adicionar à fila** (fila de categoria)

#### d) Conteúdo (`/social-planner/content?tab=...`) — repositório por origem
| Sub-aba | Colunas |
|---|---|
| CSV | Nome do CSV, Status, Formato, Contagem de publicações, Atualizado em, Mídia social, Ações |
| Recorrente | Legenda, Mídia, Status, Contagem de publicações, Data, Mídia social |
| Avaliação | Legenda, **Plano de fundo**, **Fonte**, **Classificação mínima** (só reviews ≥ N estrelas), **Frequência**, Mídia social, Status |
| RSS | URL, **Máximo de postagens por atualização**, Frequência, Atualizado em, Mídia social, Status da publicação |
| Biblioteca de modelos | Nome, Status, Contagem de publicações, Atualizado em, Mídia social, Ações |
| Aprovação | Filtro por aprovador; **"Gerar link compartilhável"** (aprovação externa pelo cliente, sem login) e "Gerencie links compartilháveis (n)"; colunas Legenda, Mídia, Data, Aprovação (Pendente/Aprovado/Rejeitado), Aprovador, Enviado por, Mídia social |
| Fila de categoria | Nome da categoria, Contagem de publicações, **Publicações por semana**, Status, Criado em, Status da publicação; "Nova fila de categoria" |

#### e) Comentários — inbox de comentários por rede
- Menu lateral por rede: Facebook, Instagram, LinkedIn, TikTok, Community, Bluesky, Threads, YouTube (Pinterest desabilitado).
- Filtros: tipo ("Todos os comentários" / não respondidos), contas, data de início e fim, busca por palavra, atualizar.
- Lista os comentários dos posts e permite responder de dentro da plataforma (moderação centralizada).

#### f) Estatísticas
- Menu lateral: Todos, Facebook, Instagram, LinkedIn, TikTok, Pinterest, YouTube, GBP, Threads, Bluesky.
- Filtro de contas e **período com comparação automática** ("23–29 nov vs 16–22 nov").
- **KPIs:** Número de publicações, Total de curtidas, Total de seguidores, Total de impressões, Total de comentários.
- **Gráfico "Desempenho de publicações"**: barras empilhadas por rede (posts por dia da semana) + linhas de Impressões, Curtidas e Comentários (eixo duplo).
- Blocos com tabela **Rede × valor × tendência %**: Número de publicações (com donut), Engajamento (curtidas, comentários, compartilhamentos), Impressões, **Alcance da publicação**, **Cliques em links por rede**.
- **Desempenho do link** (cliques dos links criados pelo **encurtador** do planner, por campanha e rede).
- **Publicações de melhor desempenho** (legenda, mídia, curtidas, comentários, compartilhamentos, rede).

#### g) Inteligência Social (BETA) — tendências para pauta
Seis painéis com ranking, volume e badge "Novo/Ascendente +x%", data de atualização e seletor de data:
Google Trends · Palavras-chave do Pinterest · Visualizações de página na Wikipédia · Palavras-chave populares do YouTube · Canais populares do YouTube · Vídeos em alta do YouTube.
*(Na sua versão, filtre por país/idioma e nicho, por exemplo saúde/BR. O original mostra tendências globais misturadas, o que tem pouco valor para clínicas.)*

#### h) Configurações do Social Planner
| Seção | Conteúdo observado |
|---|---|
| **Contas de redes sociais** | Abas por rede (Todos, GBP, Facebook, Instagram, Threads, LinkedIn, TikTok, Pinterest, YouTube, Community, Bluesky) e filtro **Todos/Ativo/Vencido**. Colunas: Conta social, **Status** (Conectado), **Tipo** (Profissional / Pessoal-Comercial / Perfil), **Validade do token em dias** (ex.: 59, 58, 27 dias, "um ano"), toggle **"Sincronizar publicações"** (importa posts nativos), excluir. Botões: "Gerenciar links de convite", "Convite para conectar redes sociais", "+ Conectar Social" |
| Comunidades / Pinterest | Configurações específicas (grupos internos, boards) |
| **Notificações** | Tipos: Pré-expiração da conta, Conta expirada, Solicitação de aprovação, Publicação aprovada, Postagem rejeitada, Falha na publicação. Cada um tem modelo de e-mail, usuários a notificar, **frequência do lembrete** e status on/off |
| Categorias sociais | CRUD de categorias (nome, status, atualizado em) |
| **Marca d'água** | Biblioteca de marcas d'água (posição, tamanho, opacidade) aplicáveis por conta |
| **Configurações globais** | "Otimização de conteúdo" (converte e redimensiona imagens para o formato de cada canal) e "Aplicar marca d'água" automaticamente |
| **Gerenciar links** (Novo) | Links compartilháveis (tipo: link de aprovação), com URL pública em domínio white-label (`link.<dominio>/sp-e/approve/...`), criado por, aprovador, atualizado em, contagem de posts e **status (ativo/vencido)** |

#### i) Endpoints observados ao carregar o planner (✅)
```
GET  /social-media-posting/{locationId}/accounts        # contas conectadas
GET  /social-media-posting/global-settings
GET  /social-media-posting/{locationId}/categories
GET  /social-media-posting/{locationId}/tags
POST /social-media-posting/{locationId}/search           # lista/calendário (filtros no body)
GET  /social-media-posting/filters/list                  # views salvas
GET  /custom-data/social-media
GET  /reporting/notification/leadgen/social-planner/integration-status?platform=...
```

#### j) O que essa sub-conta revela de importante para a spec
1. **Validade do token visível ao usuário** (dias restantes) + notificação de pré-expiração: a reconexão vira proativa.
2. **"Sincronizar publicações" por conta** + tipo "Publicação nativa": o calendário mostra também o que foi postado fora da ferramenta, e as estatísticas ficam completas.
3. **Aprovação externa por link público com expiração**, independente do login. É essencial para agência de marketing médico, onde o médico aprova.
4. **Origem do post como dimensão** (composer, CSV, RSS, fila, recorrente, review, template, nativo): filtrável e útil para relatórios.
5. **Notificações configuráveis por evento**, com destinatários e lembretes.
6. **Marca d'água e otimização automática de mídia** no momento da publicação.

### 2.2 E-mails (Email Marketing)

**Sub-abas (✅):** `Estatísticas` · `Campanhas` · `Modelos` · ⚙️ `Configurações`.

**Estatísticas (✅):**
- Filtros: campanha (todas ou uma específica) e período (últimos 7 dias…).
- **Resumo de engajamento:** funil horizontal *Entregue → Aberto → Clicado → Encomendado (pedido)*, segmentado por origem: **Campanhas por e-mail, Fluxo de trabalho, Ação em massa, Sequências**.
- **KPIs com variação vs. período anterior:** Entregues, Rejeitados (bounce), Descadastros, Reclamações de spam.
- **Série temporal** de uma métrica selecionável (taxa de abertura, cliques…).
- **Top e-mails** (tabela: título, data, entregues, abertura, cliques, tipo).
- Banner de **dados de amostra** com "Limpar dados de amostra" (ótima prática de onboarding).
- Botões **"Criado com IA"** e **"Crie campanha"**.

**Campanhas (✅):** menu lateral por origem: **E-mail · Fluxo de trabalho · Ação em massa · Sequências de e-mails**, cada uma com abas *Campanhas/Sequências (n)* e *Pastas (n)*.
- "Crie campanha" oferece: **Em branco · Modelos de marketing por e-mail (galeria) · Seus modelos · Crie uma sequência de e-mails**.
- O empty state promete reenvio para quem não abriu (*resend to unopened*) 📚.
- O editor (📚) é drag-and-drop em blocos (texto, imagem, botão, colunas, divisor, social, vídeo, timer, produto), com versão HTML/código, merge fields `{{contact.first_name}}`, teste A/B de assunto, envio de teste, agendamento e envio em lotes (*batch/drip*: X e-mails a cada Y minutos), e destinatários por smart list ou tags.

**Modelos (✅):** biblioteca com pastas, "+ Novo" e "Criado com IA".

**Configurações (✅):**
| Seção | Conteúdo |
|---|---|
| Atribuição | Janela de atribuição (dias) e "Atribuído a": todas as campanhas ou só campanhas com produtos |
| E-mails de remetentes verificados | Lista de remetentes/domínios validados |
| Preferências do remetente | Nome e e-mail padrão do remetente, destinatários de teste (até 5), reply-to |
| Fontes | Fontes customizadas para o editor |
| Rastreamento | Toggle de rastreamento de cliques; toggle de **UTM automático** em todos os links |
| Cancelar inscrição | Fluxo **Duas etapas**, **Uma etapa** ou **Dinâmico** (uma etapa se o clique ocorrer em até 5 min da entrega, senão pede confirmação; protege contra scanners de link) |
| Exportações recentes | Histórico de CSVs exportados |

### 2.3 Trechos (Snippets) (✅)
- Lista com colunas Nome, Corpo, Pasta, Tipo e Data de atualização; pastas; busca; paginação.
- **"+ Novo trecho"**: **trecho de texto** (SMS/chat) ou **trecho de e-mail**.
- Trecho de texto: nome, corpo com emoji e **merge fields** (ícone de tag), contador de caracteres e segmentos SMS, **preço aproximado do envio**, anexos, documento via URL, **envio de teste para um número** e **preview em mockup de celular**.
- Uso: inserção rápida em Conversas e Automações.

### 2.4 Temporizadores de contagem regressiva (✅)
- Lista com Nome, Tipo, Data de término/Duração e Criado em; filtros e busca.
- Galeria de modelos visuais: Minimalista, Simples, Progresso, Alarme com campainha…
- **Tipos:** **Fixo** (data/hora final), **Recorrente** e **Dinâmico** (relativo ao contato, ex.: 48h após entrar).
- Fuso horário e opção "adaptar ao fuso do contato"; link de redirecionamento enquanto ativo e **depois de vencido**.
- Aba Editoração (cores, fontes, rótulos). Saída via **"Copiar link"/"Copiar código"**: uma imagem (GIF) gerada no servidor para embutir em e-mails.

### 2.5 Links de acionamento (Trigger Links) (✅)
- Abas Link e Análise. Criar link pede **Nome** e **URL** (aceita merge fields).
- Gera uma **chave de link** que, no SMS/e-mail, vira URL rastreada **por contato**. O clique identifica o contato e dispara workflow (gatilho "Trigger Link Clicked").

### 2.6 Affiliate Manager (✅ onboarding)
- Sub-rotas: Painel, Campaign, Affiliate, Payout, Media e Configurações.
- Funções: campanhas de afiliados com regras de comissão; convite de afiliados; rastreio de cliques, leads e vendas; **pagamentos automatizados**; importação do **FirstPromoter**.

### 2.7 Brand Boards (✅)
- **Quiz de criação** (brand board: logos, cores, fontes, componentes) e **Voz da marca** (tom e diretrizes de escrita).
- "Configurações globais". Consumido por: IA de conteúdo, editor de e-mail, sites e posts.

### 2.8 Gerenciador de anúncios (Ad Manager) (✅ landing)
- "Ativar Gerenciador de anúncios"; campanhas em **Facebook/Instagram, Google e LinkedIn**.
- Modelos de anúncio por setor; relatórios por campanha, grupo, anúncio e palavra-chave.
- Pixel e rastreio de eventos de conversão; estrutura granular; duplicar campanhas; várias contas de anúncio.
- Micro-frontend `adPublishingApp` (`/ad-publishing/...`) 🔎.

---

## 3. Conexões com redes sociais — como funciona e como replicar

### 3.1 Fluxo OAuth (padrão HighLevel 📚, compatível com o observado ✅)

```mermaid
sequenceDiagram
  participant U as Usuário (tenant)
  participant FE as Front (popup)
  participant API as API Social
  participant P as Plataforma (Meta/Google/...)
  U->>FE: Clica "+ Conectar" (Facebook)
  FE->>API: GET /social/oauth/facebook/start?locationId&userId
  API-->>FE: 302 → URL de consentimento (state assinado c/ locationId)
  FE->>P: Popup de login/consentimento
  P-->>API: callback ?code&state
  API->>P: troca code → access_token (+ long-lived / refresh)
  API->>API: grava OAuthGrant (criptografado) — ainda SEM contas ativas
  API-->>FE: postMessage({grantId}) e fecha popup
  FE->>API: GET /social/oauth/facebook/grants/{grantId}/accounts
  API->>P: lista páginas/perfis/canais disponíveis
  FE->>U: Modal "Selecione quais contas adicionar"
  U->>FE: Seleciona páginas
  FE->>API: POST /social/accounts {grantId, externalIds[]}
  API-->>FE: Contas ativas (com avatar, nome, tipo)
```

**Três decisões importantes desse desenho:**
1. **Grant ≠ Account.** Um login OAuth pode dar acesso a N páginas/canais. O usuário escolhe quais viram "contas" do tenant.
2. **`state` assinado** carrega `locationId` + `userId` + nonce. Isso evita que uma conta caia no tenant errado.
3. **Convite para cliente:** link com token + senha + expiração abre um mini-portal público que roda o mesmo fluxo, só que gravando no tenant do convite.

### 3.2 Requisitos por plataforma (planeje isso cedo: são os itens de maior lead time)

| Plataforma | API | Escopos/notas | Revisão/aprovação |
|---|---|---|---|
| Facebook Pages | Meta Graph API | `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`, `read_insights`; Page token long-lived | **App Review Meta + Business Verification** |
| Instagram | Instagram Graph API (conta Business/Creator), via login do Facebook ou "Instagram Login" | `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`; publicação em 2 passos (container → publish); limite diário de posts via API | App Review Meta |
| Threads | Threads API (Meta) | `threads_basic`, `threads_content_publish` | App Review Meta |
| LinkedIn | Posts API / Community Management API | Perfil: `w_member_social`; Páginas: `w_organization_social`, `r_organization_social` | Páginas exigem aprovação no **Community Management API** (processo demorado) |
| TikTok | Content Posting API (Direct Post) | `video.publish`, `user.info.basic`; deve mostrar opções de privacidade e disclosure exigidas | **Audit do TikTok**: sem ele, posts só saem como privados |
| YouTube | YouTube Data API v3 | `youtube.upload`, `youtube.readonly`; upload resumável | Verificação OAuth do Google (escopo sensível); **cota diária** (upload consome muito, então peça aumento) |
| Pinterest | Pinterest API v5 | `pins:write`, `boards:read` | Acesso "Standard" via solicitação |
| Google Business Profile | Business Profile APIs (Local Posts) | `business.manage` | Solicitar acesso à API GBP (formulário Google) |
| Bluesky | AT Protocol | App password ou OAuth ATProto; `com.atproto.repo.createRecord`, upload de blob | Sem revisão |
| Community | Interno | Grupos da própria plataforma | — |

### 3.3 Ciclo de vida do token
- Tokens **criptografados em repouso** (KMS/envelope encryption), nunca enviados ao front.
- Job de **refresh proativo** antes de expirar (Meta long-lived ~60 dias; Google/LinkedIn/TikTok com refresh token).
- Erros de autorização (token revogado, senha trocada, permissão removida) marcam a conta como `needs_reauth`, alimentam o endpoint `integration-status`, mostram banner e enviam notificação/e-mail ao admin do tenant.
- Webhooks onde existem (Meta: comentários, menções, DMs) entram no inbox do CRM.

---

## 4. Stack e comunicação interna do sistema atual (engenharia reversa)

| Camada | O que foi encontrado | Status |
|---|---|---|
| **App shell** | SPA Vue 3 (`__VUE__`, `__VUE_I18N__`, `@vueuse`) servida de `static.leadconnectorhq.com/.../app.js` | ✅ |
| **Micro-frontends** | **Module Federation**: `__APP_MANIFEST__.federatedApps` com ~120 apps, cada um com `remoteEntry.js` versionado no CDN (ex.: `socialPlannerApp`, `lcEmailApp`/`email-home-v2`, `snippetsApp`, `countdownTimerApp`, `brandBoardsApp`, `adPublishingApp`, `contentAIApp`, `mediaCenterApp`) | ✅ |
| **Comunicação entre MFEs** | Event bus global `__FRONTEND_CORE_EVENT_BUS__`, `__HOST_CONTEXT__` (injeta location/user/token), listeners com escopo | ✅ |
| **UI** | Tailwind CSS compartilhado (`platform-frontend-tailwind-css/.../output.min.css`) + biblioteca baseada em css-render (`__cssrContext`, típico da **Naive UI**) / design system próprio "HighRise" | ✅/🔎 |
| **i18n** | vue-i18n, dicionários via `/localization/pt-BR` | ✅ |
| **Auth** | Firebase Auth (`identitytoolkit.googleapis.com`) emitindo JWT; Google Sign-In | ✅ |
| **Tempo real** | **Firestore listeners** (`Firestore/Listen/channel`, projeto `highlevel-backend`) para onboarding, notificações e status | ✅ |
| **API** | REST via gateway `backend.leadconnectorhq.com` e `services.leadconnectorhq.com`, roteado por domínio (`/social-media-posting`, `/emails`, `/reporting/notification/...`, `/locations`, `/users`, `/oauth`, `/objects`) | ✅ |
| **Notificações/banners** | Padrão "notification provider": vários GETs `/reporting/notification/{time}/{feature}/{check}` retornam se cada banner aparece | ✅ |
| **Storage/CDN** | Google Cloud Storage (`storage.googleapis.com`), CDN `assets.cdn.filesafe.space` / `cdn.msgsndr.com` | ✅ |
| **Infra backend** | Google Cloud (GKE), Node.js/TypeScript, MongoDB + Elasticsearch, Pub/Sub e filas para jobs | 🔎 (conhecimento público, não visível no front) |
| **Observabilidade/produto** | Sentry (erros/release), **Statsig** (feature flags/experimentos), Pendo (tours), Canny (feedback), GA/GTM | ✅ |
| **White-label** | `/companies/branding`, `/oauth/whitelabel`, domínio próprio da agência apontando para o mesmo app | ✅ |

**Lição principal:** o HighLevel escala com **um shell + micro-frontends por domínio + um backend de microserviços por domínio**. Para você, que começa só com Marketing, isso é excesso: comece com um **monólito modular** e só extraia serviços quando houver dor real (veja a seção 5).

---

## 5. Arquitetura recomendada para a sua plataforma (só Marketing)

### 5.1 Stack sugerida

| Camada | Escolha recomendada | Por quê |
|---|---|---|
| Monorepo | **Turborepo + pnpm** | Front, API, workers e pacotes compartilhados (tipos, SDK de redes) no mesmo repo |
| Front | **Vue 3 + Vite + TypeScript + Pinia + Vue Router + Tailwind + Naive UI** (para ficar mais perto do visual atual). Alternativa: Next.js + shadcn/ui | Mesma família tecnológica do original, o que facilita replicar UX |
| Calendário | FullCalendar (Vue) | Mês/semana/dia com drag-and-drop |
| Editor de e-mail | **Unlayer** (embed) ou GrapesJS + MJML | Construir do zero leva meses |
| API | **NestJS (Node/TS)**, REST + OpenAPI | Módulos por domínio, guards de tenant, DI |
| Banco | **PostgreSQL** com `tenant_id` em todas as tabelas + **Row-Level Security** | Isolamento forte entre tenants |
| Filas/agenda | **Redis + BullMQ** (jobs atrasados = agendamento; filas por plataforma com rate limit) | Escala bem para posts e e-mails |
| Storage | S3 / Cloudflare R2 + CDN; transcodificação com FFmpeg em worker | Vídeos para Reels/TikTok/Shorts exigem specs diferentes |
| E-mail | **Amazon SES** (ou Mailgun/SendGrid) com domínio próprio por tenant (DKIM/SPF/DMARC) + webhooks de eventos | Entregabilidade e custo |
| Tempo real | WebSocket (Socket.IO) ou SSE | Status de post, banners de reconexão |
| Auth | Auth própria (JWT + refresh) ou Clerk/Auth0 com organizations; RBAC | Agência → sub-contas → usuários |
| Segredos | Tokens OAuth cifrados com KMS | Requisito de segurança e das revisões de app |
| Observabilidade | Sentry + OpenTelemetry + logs estruturados; feature flags (GrowthBook/Statsig) | Paridade com o original |
| Infra | Docker, deploy em Fly.io/Render/AWS ECS no início | Simples antes de Kubernetes |

### 5.2 Desenho lógico

```
[Vue SPA] ──REST/WS──> [API NestJS (monólito modular)]
                         ├─ tenancy      (agency, location, users, rbac)
                         ├─ social       (oauth, accounts, posts, queues, categories, approvals, stats)
                         ├─ email        (senders, domains, templates, campaigns, sequences, stats)
                         ├─ assets       (media library, brand boards)
                         ├─ links        (trigger links, short links, UTM)
                         ├─ timers       (countdown → GIF renderer)
                         ├─ notifications(banners, integration-status)
                         └─ events       (outbox → automações/CRM)
                               │
                         [Postgres] [Redis/BullMQ] [S3/R2]
                               │
     [Workers]: publisher-{meta,linkedin,tiktok,youtube,pinterest,gbp,bluesky} · token-refresher
                · insights-sync · rss-poller · csv-importer · email-sender · email-events-ingest
                · media-transcoder · timer-gif-renderer
```

### 5.3 Modelo de dados essencial (Social + E-mail)

```text
agency(id, name, branding_json, custom_domain)
location(id, agency_id, name, timezone, settings_json)          -- o "tenant"
user(id, agency_id, email, ...) ; location_user(location_id, user_id, role, permissions_json)

social_oauth_grant(id, location_id, platform, external_user_id, access_token_enc, refresh_token_enc,
                   expires_at, scopes[], status, created_by)
social_account(id, location_id, grant_id, platform, type[page|profile|channel|board|business],
               external_id, name, avatar_url, status[active|needs_reauth|disconnected], meta_json)
social_connection_invite(id, location_id, token_hash, password_hash, expires_at, allow_manage, created_by)

social_post(id, location_id, author_id, status[draft|pending_approval|scheduled|publishing|published|partially_failed|failed],
            scheduled_at, timezone, category_id, tags[], recurrence_rule, source[manual|csv|rss|queue|ai], approval_json)
social_post_target(id, post_id, account_id, content_override_json, post_type[feed|reel|story|short|offer|event...],
                   status, external_post_id, permalink, error_code, error_message, attempts, published_at)
social_post_media(id, post_id, asset_id, order, alt_text)
social_account_group(id, location_id, name, account_ids[])
social_saved_view(id, location_id, user_id, name, filters_json)
social_approval_link(id, location_id, token_hash, approver_name, post_ids[], expires_at, status, created_by)
social_watermark(id, location_id, asset_id, position, size, opacity, account_ids[])
social_notification_rule(id, location_id, event[pre_expiry|expired|approval_requested|approved|rejected|failed],
                         email_template_id, user_ids[], reminder_frequency, enabled)
social_review_post_rule(id, location_id, min_rating, background_asset_id, font, frequency, account_ids[])
social_comment(id, account_id, external_post_id, external_comment_id, author, text, replied, created_at)
-- social_account: + sync_native_posts bool, token_expires_at (mostrado como "validade em dias")
-- social_post.source: + native | review | template
social_category(id, location_id, name, color) ; social_queue_slot(id, location_id, category_id, weekday, time)
social_rss_feed(id, location_id, url, account_ids[], template, last_item_guid, interval)
social_csv_import(id, location_id, file_url, status, rows_total, rows_ok, errors_json)
social_post_metric(target_id, captured_at, impressions, reach, likes, comments, shares, clicks, video_views)
social_account_metric(account_id, date, followers, impressions, reach, engagement)

email_domain(id, location_id, domain, dkim_status, spf_status, dmarc_status)
email_sender(id, location_id, from_name, from_email, reply_to, verified)
email_template(id, location_id, folder_id, name, design_json, html, thumbnail_url)
email_campaign(id, location_id, type[single|bulk|workflow|sequence], subject, preheader, template_id,
               audience_json, scheduled_at, batch_json, ab_test_json, status)
email_sequence_step(id, campaign_id, order, delay, template_id, subject)
email_message(id, campaign_id, contact_id, provider_msg_id, status, sent_at)
email_event(message_id, type[delivered|open|click|bounce|complaint|unsubscribe], at, meta_json)
email_settings(location_id, attribution_window_days, attribute_to, click_tracking, utm_auto, unsubscribe_mode)

snippet(id, location_id, folder_id, type[text|email], name, body, attachments_json)
trigger_link(id, location_id, name, url, key) ; trigger_link_click(link_id, contact_id, at, ua, ip_hash)
countdown_timer(id, location_id, name, type[fixed|recurring|dynamic], config_json, style_json, expired_redirect)
brand_board(id, location_id, logos_json, colors_json, fonts_json) ; brand_voice(id, location_id, tone, guidelines)
asset(id, location_id, folder_id, kind, url, size, width, height, duration, mime)
outbox_event(id, location_id, type, payload_json, published_at)   -- integra com CRM/automações
```

### 5.4 Pipeline de publicação (o coração técnico)

1. **Salvar post:** valida por plataforma (limites de caracteres, proporção e duração de mídia, número de imagens, campos obrigatórios como título no YouTube ou privacidade no TikTok). Cria 1 `social_post` + N `social_post_target`.
2. **Agendar:** um job BullMQ atrasado até `scheduled_at` (em UTC; a UI usa o fuso da location).
3. **No disparo:** um job por target, enviado à **fila da plataforma** com rate limiter (por app e por conta).
4. **Publisher:** prepara a mídia (transcode/resize), faz o upload (resumível p/ vídeo; containers no IG; init/upload/publish no TikTok), publica e grava `external_post_id`/`permalink`.
5. **Erros:** classificar em `retryable` (5xx, rate limit → backoff exponencial, máx. N tentativas) e `fatal` (token inválido → conta `needs_reauth`; mídia inválida → `failed` com mensagem legível).
6. **Status agregado** do post: `published` / `partially_failed` / `failed`. Notificação via WS e, opcionalmente, e-mail.
7. **Insights:** job periódico (ex.: 1h, 24h, 7d após publicar, depois diário) puxa métricas.
8. **Idempotência:** chave `target_id + attempt` para nunca publicar duas vezes se o worker cair depois de publicar e antes de gravar. Antes de re-tentar, verifique se o post já existe quando a API permitir.

---

## 6. Como montar a spec (estrutura recomendada)

Para cada módulo, escreva um documento com:

1. **Objetivo e personas:** dono da agência, gestor de social media, cliente final (aprovador), redator.
2. **Escopo In/Out** da versão.
3. **User stories com critérios de aceite (Gherkin).** Exemplo:
   ```gherkin
   Cenário: Post agendado com uma conta desconectada
     Dado um post agendado para FB e IG às 10:00
     E a conta do IG com status needs_reauth
     Quando chegar 10:00
     Então o post é publicado no FB
     E o target do IG fica "failed" com motivo "Reconecte o Instagram"
     E o post fica "partially_failed"
     E o usuário vê banner e notificação
   ```
4. **Telas e estados:** vazio (com dados de amostra, como o original), carregando, erro, sem permissão, sucesso. O HighLevel investe muito em empty states e onboarding.
5. **Contratos de API (OpenAPI)** e eventos emitidos (`social.post.published`, `email.link.clicked`…).
6. **Regras por plataforma:** tabela de limites, mantida como **config versionada** (os limites mudam).
7. **Requisitos não funcionais:** isolamento de tenant (RLS + testes automatizados de vazamento), SLA de publicação (ex.: 99% publicados até 60s após o horário), LGPD (consentimento, descadastro, exportação/exclusão), auditoria (quem criou, aprovou e publicou), acessibilidade, i18n (pt-BR primeiro).
8. **Métricas de sucesso:** taxa de falha por plataforma, tempo para primeira conexão, posts por tenant/semana, reconexões.
9. **Riscos e dependências externas** (seção 8).

---

## 7. Ordem de trabalho (roadmap)

> ⚠️ Este é o roadmap do módulo de Marketing completo. **Com o foco em agendamento e estatísticas, siga o roadmap priorizado da seção 10.4.** Nele, o e-mail marketing e os utilitários ficam para depois do MVP.

| Fase | Entregas | Duração estimada* |
|---|---|---|
| **0. Pré-requisitos externos (comece no dia 1, em paralelo)** | Criar apps e iniciar revisões: Meta (Business Verification + App Review), LinkedIn Community Management, TikTok audit, verificação OAuth Google (YouTube/GBP), acesso GBP API, Pinterest Standard. Domínio, política de privacidade, termos e **vídeos de screencast** exigidos nas revisões | 4–12 semanas de espera |
| **1. Fundação** | Monorepo, CI/CD, auth, **agência → locations → usuários/RBAC**, tenant switcher, shell de navegação igual ao original, RLS, feature flags, Sentry, i18n, design system (sidebar, top tabs, tabelas, modais, empty states) | 3–4 sem |
| **2. Mídia & Marca** | Media library (upload, pastas, S3, thumbnails, transcode), Brand Boards (cores, logos, fontes, voz da marca) | 2 sem |
| **3. Social — Conexões** | Framework OAuth genérico (grant → seleção de contas), começando por **Facebook + Instagram**, depois LinkedIn, YouTube, TikTok, GBP, Pinterest, Threads, Bluesky. Endpoint `integration-status` + banners. **Link de convite com senha para o cliente** | 3–4 sem |
| **4. Social — Publicação (MVP)** | Composer multi-conta com toggle "personalizar por canal", previews por rede, opções por plataforma, grupos de contas, limite de caracteres dinâmico, primeiro comentário; publicar agora/agendar/rascunho; BullMQ + publishers, retries, status; visão Lista e **Calendário com drag-and-drop**; filtros (origem, status, aprovação, autor, aprovador, categoria) serializados na URL + views salvas; tela de contas com **validade do token** | 4–5 sem |
| **5. Social — Produtividade** | Categorias + fila evergreen (posts/semana), recorrência, **CSV em massa**, **RSS auto-post** (máx. posts por atualização, frequência), **posts de avaliação** (review → imagem), biblioteca de modelos, workflow de **aprovação** + **link público de aprovação com expiração**, notificações por evento, marca d'água e otimização automática de mídia | 3–4 sem |
| **6. Social — Analytics & Engajamento** | Sync de insights + **sincronização de posts nativos**, dashboard (KPIs, comparação de períodos, por rede, top posts, encurtador de links com cliques), **inbox de comentários** por rede, Inteligência Social (tendências filtradas por país/nicho) | 3–4 sem |
| **7. E-mail** | Domínios (DKIM/SPF/DMARC), remetentes, preferências, editor (Unlayer), templates e pastas, campanhas únicas e em massa, envio em lotes, teste A/B de assunto, sequências, tracking (abertura, clique, UTM), descadastro (1 etapa, 2 etapas, dinâmico), ingestão de webhooks, dashboard de estatísticas com dados de amostra | 5–6 sem |
| **8. Utilitários** | Snippets (texto/e-mail, merge fields, preview mobile), Trigger Links (+ analytics), Countdown Timers (render de GIF no servidor, fixo/recorrente/dinâmico) | 2–3 sem |
| **9. IA** | Geração de legenda e assunto com voz da marca, variações por rede, sugestão de hashtags, geração de imagem, "Criado com IA" para e-mails | 2 sem |
| **10. Avançado (opcional)** | Inbox social (comentários/DMs via webhooks), Ad Manager (Meta Marketing API, Google Ads, LinkedIn Ads, que têm suas próprias revisões), Affiliate Manager, white-label completo (domínio por agência, branding) | 6–10+ sem |

\*Estimativas para um time pequeno (2–3 devs full-stack). A Fase 0 é o caminho crítico: sem App Review aprovado, Meta, TikTok e LinkedIn Pages não publicam em produção para terceiros.

**Critério de "pronto" do MVP (fim da Fase 6):** um tenant conecta FB, IG, LinkedIn e GBP (via convite ao cliente, inclusive), agenda 30 posts por CSV, aprova pelo calendário, publica com mais de 99% de sucesso, vê falhas acionáveis e métricas básicas.

---

## 8. Riscos e armadilhas conhecidas

- **Revisões das plataformas** são o maior risco de prazo. Grave os vídeos de demonstração com o fluxo exato pedido por cada uma.
- **Specs de mídia** mudam e diferem muito (proporções e durações de Reels/Shorts/TikTok, carrossel IG até 10 itens, GBP sem vídeo em posts etc.). Mantenha uma tabela de regras configurável e valide **no composer**, não só no publisher.
- **Rate limits / cotas:** YouTube (cota diária por projeto), IG (posts/24h por conta), LinkedIn (por app/membro). Use filas por plataforma e por conta.
- **Fuso horário e horário de verão:** guarde UTC + timezone da location; recorrência via RRULE.
- **Duplicação de posts** em retries: idempotência obrigatória (seção 5.4).
- **Tokens:** revogação silenciosa é comum, então monitore proativamente (o original consulta o status de cada plataforma a cada carregamento de página).
- **E-mail:** entregabilidade exige warm-up, supressão automática (bounce/complaint), link de descadastro em um clique (exigência Gmail/Yahoo para remetentes em massa) e proteção contra scanners de link (o modo "Dinâmico" do original resolve isso).
- **LGPD:** base legal para marketing, registro de consentimento, descadastro imediato, DPA com provedores.
- **Isolamento de tenant:** escreva testes automatizados que tentam ler e escrever recursos de outra location em todos os endpoints.

---

## 9. O que não foi possível observar (e como fechar a lacuna)

O Social Planner com contas conectadas foi mapeado na sub-conta "Mais Pacientes" (seção 2.1.1). Continuam como 📚 (referência):
- Editor de e-mail e fluxo completo de criação de campanha (nenhum rascunho foi criado para não sujar a conta).
- Fluxos de criação de CSV, RSS, fila de categoria e post de avaliação (listas vistas, formulários não abertos).
- Opções específicas do composer para FB, LinkedIn, YouTube, GBP e Pinterest (só IG e TikTok foram selecionados no teste).
- Telas internas do Affiliate Manager e do Ad Manager.

**Para completar o mapeamento:** conecte uma página de teste do Facebook/Instagram numa sub-conta sandbox e repita o mapeamento. Assim dá para capturar campo a campo o composer, os previews e os endpoints exatos (`/social-media-posting/...`).

---

## 10. 🎯 Spec aprofundada — Agendamento de Posts e Estatísticas (pilares do produto)

Esta seção é a mais importante do documento. Ela tem três camadas:
1. **O que o original faz** (✅ observado na sub-conta "Mais Pacientes").
2. **Onde o original é fraco**: são as oportunidades para o seu produto ser melhor, não só igual.
3. **A spec do seu produto**: modelo, motor, UX, critérios de aceite.

---

### 10.1 Agendamento de posts

#### 10.1.1 Como o original funciona (✅)

| Elemento | Comportamento observado |
|---|---|
| **Modos de saída do composer** | Publicar agora · Agendar · Enviar para aprovação · Recorrente · Adicionar à fila · Salvar para mais tarde (rascunho) |
| **Modal "Agendar"** | Mini-calendário (navegação mês/ano), hora + minuto (passo de 15 min) + AM/PM, **fuso da sub-conta exibido** (GMT-03:00 America/Sao_Paulo) |
| **"Melhor horário para publicar"** | 3 chips de faixa horária (ex.: 19–20h, 12–13h, 17–18h). Tooltip diz que é baseado na atividade dos seguidores e nos padrões de engajamento e alega "+30% de chance de engajamento". Clicar preenche o horário |
| **Modal "Recorrente"** | "Repetir a cada" **N + unidade (Dia/Semana/Mês/Ano)**, horário de publicação, **intervalo de datas (início → fim)** e frase de confirmação "A primeira execução será em {data hora tz}" |
| **Fila de categoria** | Escolhe uma categoria; toggle **"Habilitar colocação em fila de publicações futuras"** (todo post novo da categoria entra na fila); toggle **"Priorizar novo conteúdo"** (novo passa na frente). A lista mostra **Publicações por semana** e o status da fila |
| **Calendário** | Mês e Semana. Cards com hora, trecho, mídia (+N), conta, status (Publicado/Rascunho/Programado), **métricas inline** (curtidas, compartilhamentos, comentários) e "Veja mais N" |
| **Lista** | Colunas Legenda, Mídia, Status, Tipo/origem, Data, Contas; busca; filtros avançados; paginação |
| **Ações por post (⋮)** | Editar · **Clonar** · **Executar como Anúncio** (boost via Ad Manager) · Excluir |
| **Ações em massa** | Seleção por página ou "Selecionar tudo (542)" → **só Excluir** |
| **Filtros** | Origem (8 tipos), status (6), aprovação, criado por, aprovador, categoria; views salvas; estado na URL |

#### 10.1.2 Lacunas do original = suas oportunidades

| # | Lacuna observada | O que fazer no seu produto |
|---|---|---|
| G1 | A visão **Semana não tem grade horária** (é só um "mês com 7 colunas") | Semana e Dia com **grade de horas**, posts posicionados no horário e drag-and-drop vertical para mudar a hora |
| G2 | **Ações em massa só excluem** | Reagendar em massa (deslocar X dias/horas), trocar categoria, duplicar para outras contas, enviar para aprovação, aprovar, mover para rascunho |
| G3 | **Recorrência sem dias específicos** (o card de marketing promete "terça e quinta", mas o modal só tem "a cada N dias/semanas") | Recorrência no padrão **RRULE (RFC 5545)**: dias da semana, N-ésimo dia do mês, vários horários por dia, exceções (pular feriados) |
| G4 | "Melhor horário" parece **genérico** (as mesmas faixas para qualquer conta) | Calcular **por conta e por formato** a partir do histórico próprio (heatmap dia × hora), com fallback por nicho |
| G5 | AM/PM em interface pt-BR | Formato 24h conforme o locale |
| G6 | **Sem indicação de densidade ou buracos** no calendário | Indicador de carga por dia, alerta de "2 posts na mesma conta com menos de X min" e destaque de dias sem post |
| G7 | Criar post exige o botão "Nova publicação" | **Clique em slot vazio** abre o composer já com data, hora e conta |
| G8 | Status de falha pouco explicativo na lista | Badge de falha por **target** com motivo legível e botão "Tentar novamente" / "Reconectar conta" |
| G9 | Fila sem visualização dos **slots** | Tela de fila mostrando os próximos 4 semanas de slots preenchidos/vazios e a ordem dos itens (arrastar para reordenar) |
| G10 | Miniaturas apontam para o CDN do Instagram e **quebram (HTTP 403 observado)** | Sempre copiar mídia e thumbnail para o seu storage |

#### 10.1.3 Modelo de domínio do agendamento

```text
Post (conteúdo-base, autor, categoria, tags, origem)
 ├── PostTarget × N  (uma conta + formato + overrides + status próprio + external_id)
 ├── Schedule        (one_off | recurring | queue | immediate | draft)
 │     ├── run_at_utc, timezone           (one_off)
 │     ├── rrule, dtstart, until, tz      (recurring)  → gera PostOccurrence
 │     └── queue_id, position             (queue)
 └── Approval        (status, approver, link_id, comentários)

PostOccurrence (para recorrência): post_id, occurrence_at_utc, status, target_results[]
Queue: category_id, slots[] (weekday, hh:mm, tz), auto_enqueue_new, prioritize_new,
       recycle (bool), min_days_between_repeats, posts_per_week (derivado)
```

**Máquina de estados do PostTarget:**
```
draft ─┬─> pending_approval ─┬─> approved ─> scheduled
       │                     └─> rejected ─> draft
       └─> scheduled ─> queued_for_dispatch ─> publishing ─┬─> published ─> (insights sync)
                                                           ├─> retrying ─> publishing
                                                           └─> failed (fatal | needs_reauth | media_invalid)
scheduled ─> canceled          published ─> deleted_on_platform (detectado no sync)
```
O status do **Post** é derivado dos targets: `published`, `partially_failed`, `failed`, `scheduled`, `draft`, `pending_approval`.

#### 10.1.4 Motor de agendamento (backend)

**Desenho recomendado: banco como fonte da verdade + dispatcher por polling.** Só jobs atrasados no Redis não bastam, porque somem em falha e são difíceis de reagendar em massa.

1. Cada `PostTarget` agendado tem `run_at_utc` indexado.
2. Um **dispatcher** roda a cada 15–30 s:
   `SELECT ... WHERE status='scheduled' AND run_at_utc <= now() + interval '60s' ORDER BY run_at_utc FOR UPDATE SKIP LOCKED LIMIT 500`.
   Ele marca `queued_for_dispatch` e enfileira no BullMQ com `delay = run_at - now`.
3. **Filas por plataforma** (`publish:instagram`, `publish:tiktok`…) com rate limit por app e por conta, e concorrência configurável.
4. **Pré-processamento antecipado:** X minutos antes do horário (ex.: 10 min), um job "prepare" valida o token, faz transcode/resize e, onde a API permite, faz **upload antecipado** (container do IG, upload do TikTok/YouTube). Assim a publicação sai no minuto certo mesmo com vídeo pesado.
5. **Idempotência:** chave `target_id:attempt`. Antes de re-tentar após timeout, consulte a plataforma (quando possível) para ver se o post já existe.
6. **Retries:** backoff exponencial (1, 2, 5, 10, 30 min, máx. 5). Erros fatais não re-tentam.
7. **Recorrência:** um job diário **materializa** as ocorrências das próximas 8 semanas a partir da RRULE. Assim elas aparecem no calendário e podem ser editadas uma a uma ("só esta" ou "esta e as próximas").
8. **Fila (evergreen):** um job preenche os próximos slots vazios com o próximo item da fila (prioridade: novo > antigo; respeita `min_days_between_repeats`). Itens já publicados voltam ao fim da fila se `recycle=true`.
9. **Fuso e horário de verão:** guarde `run_at_utc` + `timezone`. Recorrências são calculadas no fuso local e convertidas a cada ocorrência (09:00 continua 09:00 mesmo com mudança de offset).
10. **Edição de post agendado:** permitida até `queued_for_dispatch`. Depois disso, só cancelar. Post já publicado: editar só onde a API permite (FB, LinkedIn, YouTube, GBP); para os outros, mostrar "não editável nesta rede".
11. **Pausa de conta:** se a conta for para `needs_reauth`, os targets futuros dela ficam `on_hold`. Notifica o usuário e retoma automaticamente ao reconectar (posts vencidos durante a pausa pedem confirmação).

#### 10.1.5 Algoritmo de "melhor horário" (melhor que o original)
1. Para cada conta, use os posts dos últimos 90 dias: taxa de engajamento = interações ÷ alcance (ou ÷ seguidores, se não houver alcance).
2. Agregue em uma grade de **7 dias × 24 horas**, com suavização (média com as horas vizinhas) e peso maior para os posts recentes.
3. Mínimo de 20 posts. Abaixo disso, use o **benchmark do nicho** (agregado anônimo dos tenants do mesmo segmento, ex.: saúde) e, por último, um padrão por rede.
4. Separe por formato (Reel ≠ feed ≠ Story ≠ Short).
5. A UI sugere os 3 melhores horários **livres** (sem conflito com outro post da conta) e explica "baseado em N posts dos últimos 90 dias".

#### 10.1.6 UX do calendário (spec)
- **Visões:** Mês · Semana (grade horária) · Dia · Lista · **Fila**. Lembrar a última visão por usuário.
- **Interações:** arrastar card para outro dia ou hora (confirmação se o post já estava aprovado, porque reagendar invalida a aprovação, o que é configurável); `Shift+arrastar` = duplicar; clique em slot vazio = criar; hover = preview grande; botão "Hoje"; navegação ‹ ›.
- **Card:** hora · ícones das contas com status individual (bolinha verde/vermelha/cinza) · origem · categoria (cor) · miniatura · métricas inline se publicado.
- **Barra superior:** filtro de contas (avatares), intervalo, busca, filtros avançados, views salvas, **filtros na URL**.
- **Densidade:** contador por dia, aviso de conflito, sombreado de dias sem post.
- **Fuso:** sempre visível; opção de ver no fuso do usuário ou no da conta.
- **Acessibilidade:** navegação por teclado no calendário, labels ARIA (o original expõe chaves i18n cruas como `socialPlannerApp.accessibility.postActionsMenu`, um bug a não repetir).

#### 10.1.7 Importação CSV (spec)
Colunas: `data`, `hora`, `contas` (handles ou ids), `legenda`, `primeiro_comentario`, `midia_urls` (separadas por `|`), `formato` (feed/reel/story/short), `categoria`, `tags`, `link`, `overrides_<rede>_legenda`.
Fluxo: **upload → mapeamento de colunas → validação linha a linha** (erros inline e por rede) **→ revisão em grade editável → confirmar**. Gera um `CsvImport` rastreável e permite desfazer a importação inteira enquanto nada foi publicado.

#### 10.1.8 Critérios de aceite principais (Gherkin resumido)
```gherkin
Cenário: Pontualidade
  Dado 100 posts agendados para 10:00 em 5 redes
  Então ≥ 99% são publicados entre 10:00:00 e 10:01:00 (excluindo erros da plataforma)

Cenário: Recorrência com dias específicos
  Dado uma recorrência "toda terça e quinta às 09:00 até 31/03"
  Quando o horário de verão muda
  Então as ocorrências continuam às 09:00 locais

Cenário: Editar só uma ocorrência
  Dado uma série recorrente
  Quando edito a ocorrência de 12/02 com "somente esta"
  Então as demais ocorrências mantêm o conteúdo original

Cenário: Conta desconectada
  Dado posts futuros na conta X
  Quando o token da conta X é revogado
  Então os targets da conta X ficam "on_hold", o admin é notificado
  E ao reconectar, os posts futuros voltam a "scheduled" e os vencidos pedem confirmação

Cenário: Reagendar em massa
  Dado 20 posts selecionados
  Quando aplico "adiar 2 dias"
  Então todos mudam de data mantendo hora e fuso, e posts aprovados voltam para aprovação (se configurado)
```

#### 10.1.9 Requisitos não funcionais do agendamento
- **Pontualidade:** p99 ≤ 60 s de atraso. **Taxa de sucesso:** ≥ 99,5%, excluindo rejeições da plataforma.
- **Zero duplicidade** (teste de caos: matar o worker no meio da publicação).
- **Auditoria:** quem criou, editou, aprovou, reagendou e publicou, com timestamps.
- **Escala inicial:** 50 mil posts/mês. O desenho suporta 10× com mais workers.

---

### 10.2 Estatísticas e métricas

#### 10.2.1 Como o original funciona (✅)

| Elemento | Comportamento observado |
|---|---|
| Navegação | Menu lateral: Todos · Facebook · Instagram · LinkedIn · TikTok · Pinterest · YouTube · GBP · Threads · Bluesky |
| Filtros | Seletor de contas (avatares); período com presets **Personalizado / Últimos 7 / 14 / 30 dias**; **"Comparar com: Período anterior"** (datas editáveis) |
| KPIs | Número de publicações · Total de curtidas · Total de seguidores · Total de impressões · Total de comentários |
| Gráfico principal | Barras empilhadas por rede (posts por dia da semana) + linhas Impressões/Curtidas/Comentários em eixo secundário |
| Blocos por métrica | Tabela **Rede × valor × tendência %** para: Nº de publicações (+ donut), Engajamento (curtidas, comentários, compartilhamentos), Impressões, **Alcance**, **Cliques em links** |
| Links | **Desempenho do link**: cliques dos links do encurtador, por campanha e rede |
| Ranking | **Publicações de melhor desempenho** (legenda, mídia, curtidas, comentários, compartilhamentos, rede) |
| No calendário | Métricas inline em cada card publicado |

#### 10.2.2 Lacunas do original = suas oportunidades

| # | Lacuna observada | O que fazer no seu produto |
|---|---|---|
| S1 | **Inconsistência de dados**: os KPIs mostravam 0 curtidas e 0 seguidores, enquanto o ranking de top posts mostrava posts com 10 curtidas | Uma **camada única de métricas** (mesma fonte para KPI, tabela e ranking) + **"atualizado há X min"** visível |
| S2 | As páginas por rede são **idênticas e genéricas** (YouTube sem views ou tempo de exibição; TikTok sem views; IG sem salvamentos/Reels) | **Dicionário de métricas por rede** (10.2.3) com dashboards específicos por rede |
| S3 | Sem **crescimento de seguidores** ao longo do tempo | Série diária de seguidores por conta (snapshot diário) |
| S4 | Presets só até **30 dias** | 7/14/30/90 dias, este mês, mês passado, trimestre, ano, personalizado; comparação com o período anterior **ou** o mesmo período do ano anterior |
| S5 | **Sem drill-down por post** | Drawer de post com curva de métricas no tempo (1h, 6h, 24h, 72h, 7d, 30d) e comparação com a mediana da conta |
| S6 | Sem análise por **categoria, origem, formato ou dia/hora** | Quebras por categoria, formato (Reel/feed/carrossel/Story/Short), origem (CSV/fila/recorrente) e **heatmap dia × hora**, que alimenta o "melhor horário" |
| S7 | **Sem exportação e sem relatório agendado** | Export CSV/PDF + **relatório white-label por e-mail** (semanal/mensal) para o cliente (médico), com logo da agência |
| S8 | Thumbnails quebradas (CDN externo, 403) | Mídia e thumbnails no seu storage |
| S9 | Sem metas | **Metas por conta** (ex.: 8 posts/mês, engajamento ≥ 3%) com progresso no dashboard |
| S10 | Sem visão de agência | **Visão multi-tenant da agência**: ranking das sub-contas por engajamento/crescimento, clientes sem posts agendados para os próximos 7 dias |

#### 10.2.3 Dicionário de métricas (camada normalizada)

Defina **nomes canônicos** e mapeie de cada API. *Confirme cada mapeamento na documentação vigente antes de implementar: as plataformas renomeiam e descontinuam métricas com frequência. A Meta, por exemplo, passou a priorizar "views" no lugar de "impressions" em 2025.*

| Métrica canônica | Definição | IG | FB | YouTube | TikTok | LinkedIn | Pinterest | GBP |
|---|---|---|---|---|---|---|---|---|
| `views` / `impressions` | exibições | ✔ | ✔ | views | views | impressions | impressions | views (perfil) |
| `reach` | contas únicas | ✔ | ✔ | — | — | uniqueImpressions | — | — |
| `likes` / reações | | ✔ | reações | likes | likes | reactions | — | — |
| `comments` | | ✔ | ✔ | ✔ | ✔ | ✔ | — | — |
| `shares` | | ✔ | ✔ | ✔ | ✔ | reposts | — | — |
| `saves` | | ✔ | — | — | (favorites*) | — | saves | — |
| `link_clicks` | cliques no link | via encurtador | ✔ | — | — | clicks | outbound clicks | cliques site |
| `watch_time` / `avg_view_duration` | vídeo | Reels* | vídeo* | ✔ (Analytics API) | ✔* | — | — | — |
| `followers` (diário) | snapshot | ✔ | ✔ | subscribers | ✔ | ✔ | ✔ | — |
| `calls` / `directions` | ações locais | — | — | — | — | — | — | ✔ (Performance API) |

\* disponibilidade depende de escopo, tipo de conta ou nível de acesso da API.

**Métricas derivadas (fórmulas fixas e documentadas na UI via tooltip):**
- `engagement = likes + comments + shares + saves`
- `engagement_rate_by_reach = engagement ÷ reach` (padrão). Fallback: `engagement ÷ followers` no dia do post. Mostre qual fórmula foi usada.
- `follower_growth = followers_fim − followers_início`; `growth_rate = growth ÷ followers_início`
- `posting_consistency = posts publicados ÷ posts planejados` (meta)
- `link_ctr = link_clicks ÷ views`

#### 10.2.4 Pipeline de dados

```
[Publisher] ─ published(target) ─┐
                                 ▼
[Scheduler de coleta] → jobs insights:post  em T+1h, 6h, 24h, 72h, 7d, 30d (depois congela)
                      → jobs insights:account diário (seguidores, alcance da conta, views do perfil)
                      → sync:native-posts a cada 6h (posts feitos fora da ferramenta, se "Sincronizar" ligado)
[Workers por rede] → normaliza para métricas canônicas → grava
[Rollups] → materialized views / tabelas agregadas diárias por conta, rede, categoria, formato, hora
[API de analytics] → sempre lê dos rollups (rápido e consistente)
```

**Armazenamento:**
```text
post_metric_snapshot(target_id, captured_at, metric, value)          -- série do post
post_metric_latest(target_id, metric, value, captured_at)            -- valor atual (para tabelas/ranking)
account_metric_daily(account_id, date, metric, value)                 -- seguidores, alcance da conta...
agg_daily(location_id, date, platform, account_id, category_id, format, source, hour, metric, value)
metric_sync_status(account_id, last_success_at, last_error, next_run_at) -- para "atualizado há X min"
```
- Postgres resolve bem no início (particionado por mês). Para ir além de alguns milhões de linhas/mês, considere **TimescaleDB** ou **ClickHouse** para os agregados.
- Respeite as cotas: escalone as coletas, priorize posts recentes e faça back-off por conta.

#### 10.2.5 API de analytics (contrato)
```
GET /analytics/overview?locationId&accounts[]&platforms[]&from&to&compare=previous|yoy
    → { kpis:[{metric,value,prev,delta_pct}], freshness:{oldest_sync_at} }
GET /analytics/timeseries?metric=views&groupBy=day|week&split=platform|account|format
GET /analytics/breakdown?metric=engagement_rate&by=platform|account|category|format|source|weekday_hour
GET /analytics/posts?sort=engagement_rate&limit=20&filters...      → ranking com métricas latest
GET /analytics/posts/{targetId}                                    → curva + comparação com a mediana
GET /analytics/best-times?accountId&format
GET /analytics/links?from&to                                        → encurtador: cliques por link/rede/campanha
POST /analytics/exports  {format: csv|pdf, ...}                     → job assíncrono + download
POST /analytics/report-schedules {cron, recipients[], template, accounts[]}  → relatório recorrente
```

#### 10.2.6 Layout do dashboard (spec)
1. **Header:** contas · período (presets + personalizado) · comparação (anterior/ano anterior) · "Atualizado há 12 min" · Exportar · Agendar relatório.
2. **KPI cards** (6): Publicações, Alcance, Views, Engajamento, Taxa de engajamento, Crescimento de seguidores. Cada um com delta %, sparkline e tooltip da fórmula.
3. **Série temporal** com seletor de métrica e split por rede/conta.
4. **Heatmap dia × hora** da taxa de engajamento, com botão "usar como melhores horários".
5. **Quebras:** por formato, categoria e origem (barras horizontais).
6. **Top/Bottom posts** (ranking alternável), com clique abrindo o drawer do post.
7. **Seguidores:** linha diária por conta.
8. **Links:** cliques do encurtador por link e campanha (UTM).
9. **Metas:** progresso por conta (posts/mês, taxa de engajamento).
10. **Abas por rede** com as métricas exclusivas (YouTube: tempo de exibição e duração média; Reels/TikTok: views e retenção quando disponível; Pinterest: saves e outbound; GBP: ligações e rotas).
11. **Visão agência:** tabela de sub-contas com KPIs, tendência e alerta "sem posts agendados nos próximos 7 dias".

#### 10.2.7 Critérios de aceite principais
```gherkin
Cenário: Consistência
  Dado qualquer período e filtro
  Então a soma de "likes" nos KPIs é igual à soma da coluna likes da tabela de posts para o mesmo filtro

Cenário: Frescor
  Então o dashboard exibe o horário da sincronização mais antiga entre as contas filtradas
  E se alguma conta estiver sem sincronizar há mais de 24h, mostra alerta com o motivo (ex.: token expirado)

Cenário: Comparação
  Dado o período 01–30/11 com "ano anterior"
  Então os deltas usam 01–30/11 do ano anterior, com o mesmo filtro de contas

Cenário: Relatório agendado
  Dado um relatório mensal configurado para o cliente
  Quando chega o dia 1º às 08:00 (fuso da sub-conta)
  Então o cliente recebe um PDF com a marca da agência e os números do mês anterior
```

#### 10.2.8 Requisitos não funcionais das estatísticas
- Dashboard carrega em < 1,5 s (p95) para 12 meses de dados de uma sub-conta (por isso os rollups).
- Métricas de post coletadas até T+24h com ≥ 98% de cobertura.
- Nenhum valor exibido sem fonte rastreável (snapshot + horário).
- Timezone da sub-conta para agrupar por dia.

---

### 10.3 Integração entre os dois pilares (o diferencial)
- **Feedback loop:** as estatísticas alimentam o "melhor horário" (10.1.5), que alimenta o modal de agendamento e os slots da fila.
- **Métricas no calendário:** cards publicados mostram os KPIs, e um toggle "colorir por desempenho" pinta os cards de vermelho a verde conforme o engajamento relativo à mediana.
- **Reaproveitar o que performou:** no ranking, os botões "Clonar" e "Reagendar" enviam o post para a fila evergreen.
- **Alertas:** "Sua conta X não tem posts nos próximos 5 dias" e "O engajamento caiu 30% vs o mês passado".

---

### 10.4 Roadmap priorizado para esse foco

| Ordem | Fase | Entregas | Duração* |
|---|---|---|---|
| 0 | Pré-requisitos externos (paralelo, dia 1) | App Review Meta, TikTok audit, LinkedIn CMA, Google OAuth (YouTube/GBP), **pedir os escopos de insights junto com os de publicação** | 4–12 sem (espera) |
| 1 | Fundação | Tenancy (agência → sub-contas), RBAC, shell/UI, storage de mídia | 3–4 sem |
| 2 | Conexões | OAuth (grant → contas), validade do token, status, convite ao cliente. Começar por **Instagram + Facebook**, depois TikTok, YouTube, LinkedIn, GBP | 3 sem |
| 3 | **Motor de agendamento** | Modelo + máquina de estados, dispatcher, filas por rede, prepare antecipado, idempotência, retries, on_hold por conta | 3 sem |
| 4 | **Composer + calendário** | Composer completo, modal de agendamento, calendário Mês/Semana-grade/Dia/Lista com drag-and-drop, filtros na URL, ações em massa completas | 4 sem |
| 5 | **Coleta de métricas** | Jobs de insights (post e conta), sync de posts nativos, dicionário normalizado, rollups, status de frescor | 3 sem |
| 6 | **Dashboard de estatísticas** | KPIs, séries, comparação, breakdowns, heatmap, top posts, drawer do post, abas por rede, seguidores | 3–4 sem |
| 7 | **Loop inteligente** | Melhor horário por conta, recorrência RRULE, fila evergreen com slots visuais, CSV com revisão, métricas no calendário | 3 sem |
| 8 | Relatórios & agência | Export CSV/PDF, relatório agendado white-label, metas, visão agência multi-sub-conta, alertas | 2–3 sem |
| 9 | Colaboração | Aprovação interna e por link público, notificações por evento | 2 sem |
| — | Pós-MVP | E-mail marketing, snippets, timers, trigger links, inbox de comentários, Inteligência Social, Ad Manager | — |

\*Time de 2–3 devs full-stack. **MVP do foco = fases 1–6 (~19–21 semanas de desenvolvimento)**, com a Fase 0 correndo em paralelo desde o início.

**Definição de pronto do MVP:** uma agência conecta IG, FB, TikTok e YouTube de um cliente; agenda 1 mês de conteúdo pelo calendário (incluindo recorrências); ≥ 99,5% publica no horário; o dashboard mostra métricas consistentes por rede e por post, com comparação de período e "atualizado há X min".

---

## 11. Versão "VPS única" (ex.: Hostinger KVM) — infraestrutura enxuta

O desenho da seção 5 continua valendo: é um monólito modular. Aqui ele roda inteiro em **uma VPS com Docker Compose**. Só duas coisas ficam fora: **mídia** (object storage) e **envio de e-mail** (SES ou similar).

### 11.1 Topologia

```
                    Internet
                       │  443/80
                 ┌─────▼─────┐
                 │   Caddy   │  HTTPS automático, serve o SPA (estático), proxy /api e /ws
                 └─────┬─────┘
          ┌────────────┼──────────────┐
     ┌────▼────┐  ┌────▼─────┐  ┌─────▼──────┐
     │   api   │  │ worker   │  │ scheduler  │   ← mesma imagem Docker, comandos diferentes
     │ NestJS  │  │ BullMQ   │  │ dispatcher │
     └────┬────┘  └────┬─────┘  └─────┬──────┘
          └──────┬─────┴──────────────┘
          ┌──────▼──────┐   ┌───────────┐
          │ PostgreSQL  │   │   Redis   │   (volumes em disco NVMe da VPS)
          └─────────────┘   └───────────┘
   Externos: Cloudflare R2 (mídia + backups) · Amazon SES (e-mail) · Sentry · APIs das redes
```

| Processo | Função | Escala |
|---|---|---|
| `api` | REST + WebSocket, OAuth callbacks, upload de mídia (URL pré-assinada para o R2) | 1 réplica (2 quando crescer) |
| `scheduler` | Dispatcher a cada 15–30 s, materializa recorrências, preenche filas, agenda coletas de métricas | **sempre 1 réplica** |
| `worker` | Publicação por rede, prepare de mídia (FFmpeg), coleta de insights, CSV, RSS, relatórios PDF | 1 réplica com concorrência por fila. Limite de CPU para o FFmpeg não sufocar a API |

### 11.2 Dimensionamento

| Fase | Plano sugerido | Observação |
|---|---|---|
| Desenvolvimento / staging | KVM 1 (1 vCPU, 4 GB) | Suficiente sem transcode pesado |
| MVP em produção (até ~30 sub-contas) | **KVM 2 (2 vCPU, 8 GB, 100 GB)** | Mídia fica no R2, então o disco serve só para banco e logs |
| Com transcode de vídeo frequente / 100+ sub-contas | **KVM 4 (4 vCPU, 16 GB)** | O FFmpeg é o que mais consome CPU |

Escolha o **datacenter em São Paulo** (menor latência para os usuários). Calcule o custo pelo **preço de renovação**, não pelo promocional.

### 11.3 Estrutura do monorepo

```
marketing-platform/
├── apps/
│   ├── web/                 # Vue 3 + Vite + Pinia + Naive UI + Tailwind
│   └── server/              # NestJS (api, worker e scheduler no mesmo código)
│       └── src/
│           ├── main.api.ts
│           ├── main.worker.ts
│           ├── main.scheduler.ts
│           ├── modules/
│           │   ├── tenancy/      # agency, location, users, rbac
│           │   ├── social/       # oauth, accounts, posts, targets, queues, approvals
│           │   ├── scheduling/   # dispatcher, rrule, best-times
│           │   ├── publishers/   # instagram, facebook, tiktok, youtube, linkedin, gbp...
│           │   ├── analytics/    # coleta, normalização, rollups, API de analytics
│           │   ├── media/        # R2 presigned, ffmpeg, thumbnails
│           │   └── notifications/
│           └── db/               # migrations (Prisma ou Drizzle)
├── packages/
│   ├── shared/              # tipos, DTOs, regras por plataforma (limites, specs de mídia)
│   └── ui/                  # componentes compartilhados (opcional)
├── infra/
│   ├── docker-compose.yml
│   ├── Caddyfile
│   ├── .env.example
│   └── scripts/backup.sh
├── turbo.json
└── pnpm-workspace.yaml
```

### 11.4 `infra/docker-compose.yml` (referência)

```yaml
name: mkt

x-app: &app
  image: ghcr.io/SEU_USUARIO/marketing-server:${APP_VERSION:-latest}
  env_file: .env
  restart: always
  depends_on:
    postgres: { condition: service_healthy }
    redis:    { condition: service_healthy }
  logging:
    driver: json-file
    options: { max-size: "20m", max-file: "5" }

services:
  caddy:
    image: caddy:2
    restart: always
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./web-dist:/srv/web:ro          # build estático do Vue
      - caddy_data:/data
      - caddy_config:/config
    depends_on: [api]

  api:
    <<: *app
    command: ["node", "dist/main.api.js"]
    expose: ["3000"]
    deploy:
      resources: { limits: { cpus: "1.0", memory: 1536M } }
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:3000/health"]
      interval: 15s
      timeout: 5s
      retries: 5

  scheduler:
    <<: *app
    command: ["node", "dist/main.scheduler.js"]   # manter 1 réplica
    deploy:
      resources: { limits: { cpus: "0.5", memory: 512M } }

  worker:
    <<: *app
    command: ["node", "dist/main.worker.js"]
    deploy:
      resources: { limits: { cpus: "1.5", memory: 3G } }   # FFmpeg roda aqui
    tmpfs:
      - /tmp:size=2g                                       # arquivos temporários de transcode

  postgres:
    image: timescale/timescaledb:latest-pg16     # Postgres 16 + extensão Timescale (opcional)
    restart: always
    environment:
      POSTGRES_DB: ${PG_DB}
      POSTGRES_USER: ${PG_USER}
      POSTGRES_PASSWORD: ${PG_PASSWORD}
    volumes: [pg_data:/var/lib/postgresql/data]
    command: >
      postgres -c shared_buffers=1GB -c effective_cache_size=3GB
               -c work_mem=16MB -c max_connections=100
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${PG_USER} -d ${PG_DB}"]
      interval: 10s
      retries: 10

  redis:
    image: redis:7-alpine
    restart: always
    command: ["redis-server", "--appendonly", "yes", "--maxmemory-policy", "noeviction"]
    volumes: [redis_data:/data]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      retries: 10

  uptime-kuma:
    image: louislam/uptime-kuma:1
    restart: always
    volumes: [kuma_data:/app/data]
    expose: ["3001"]

volumes:
  caddy_data: {}
  caddy_config: {}
  pg_data: {}
  redis_data: {}
  kuma_data: {}
```

**Por que esses parâmetros:**
- Redis com **`noeviction` + AOF**: o BullMQ não pode perder jobs por falta de memória nem em restart.
- Os valores de memória do Postgres são para uma VPS de 8 GB (KVM 2). Ajuste proporcionalmente no KVM 4.
- O Postgres e o Redis **não expõem portas** para a internet; só a rede interna do Compose os alcança.
- Os limites de CPU e memória garantem que um transcode no `worker` não deixe a API lenta.

### 11.5 `infra/Caddyfile`

```caddy
app.seudominio.com.br {
    encode zstd gzip

    handle /api/* {
        reverse_proxy api:3000
    }
    handle /ws/* {
        reverse_proxy api:3000
    }
    handle /oauth/* {                 # callbacks das redes sociais
        reverse_proxy api:3000
    }
    handle {
        root * /srv/web
        try_files {path} /index.html  # SPA
        file_server
    }

    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options nosniff
        Referrer-Policy strict-origin-when-cross-origin
    }
}

status.seudominio.com.br {
    basic_auth {
        admin HASH_GERADO_COM_caddy_hash-password
    }
    reverse_proxy uptime-kuma:3001
}

# White-label: domínios próprios das agências com TLS on-demand
# (exige endpoint "ask" que valide se o domínio pertence a um tenant)
# :443 { tls { on_demand } reverse_proxy api:3000 }
```

### 11.6 `.env.example` (principais variáveis)

```dotenv
APP_VERSION=latest
NODE_ENV=production
APP_URL=https://app.seudominio.com.br
PG_DB=mkt
PG_USER=mkt
PG_PASSWORD=trocar
DATABASE_URL=postgresql://mkt:trocar@postgres:5432/mkt
REDIS_URL=redis://redis:6379
JWT_SECRET=trocar
TOKEN_ENCRYPTION_KEY=chave-32-bytes-base64     # cifra tokens OAuth em repouso (AES-256-GCM)

R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET_MEDIA=mkt-media
R2_BUCKET_BACKUPS=mkt-backups
MEDIA_PUBLIC_URL=https://media.seudominio.com.br

SES_REGION=sa-east-1
SES_ACCESS_KEY_ID=
SES_SECRET_ACCESS_KEY=

META_APP_ID=
META_APP_SECRET=
TIKTOK_CLIENT_KEY=
TIKTOK_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
LINKEDIN_CLIENT_ID=
LINKEDIN_CLIENT_SECRET=

SENTRY_DSN=
```

> Nunca versionar o `.env` real. Na VPS, use `chmod 600 .env`.

### 11.7 Mídia no R2 (fluxo recomendado)
1. O front pede uma **URL pré-assinada** para a `api` e faz upload **direto para o R2**. O arquivo não passa pela VPS.
2. O `worker` baixa do R2 para `/tmp` só quando precisa transcodificar ou gerar thumbnail, e devolve o resultado ao R2.
3. As redes sociais (IG, por exemplo, que exige URL pública da mídia) buscam pela URL pública do bucket (`MEDIA_PUBLIC_URL`).
4. Thumbnails e métricas de posts **sempre copiadas** para o seu storage, nunca linkadas no CDN da rede (evita o 403 visto no original).
5. Política de ciclo de vida no bucket: apagar arquivos temporários de transcode depois de 7 dias.

### 11.8 Backup e restauração

`infra/scripts/backup.sh` (cron diário às 03:30):

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

STAMP=$(date +%Y%m%d-%H%M)
FILE="/tmp/pg-${STAMP}.dump"

docker compose exec -T postgres pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$FILE"

# Envia para o R2 (rclone configurado com um remote "r2")
rclone copy "$FILE" "r2:${R2_BUCKET_BACKUPS}/postgres/"
rm -f "$FILE"

# Retenção: mantém 30 dias
rclone delete "r2:${R2_BUCKET_BACKUPS}/postgres/" --min-age 30d
```

```cron
30 3 * * * /opt/mkt/infra/scripts/backup.sh >> /var/log/mkt-backup.log 2>&1
```

- **Também:** snapshots semanais da VPS pelo painel da Hostinger (seguro contra erro no servidor inteiro).
- **Teste de restauração mensal:** `pg_restore` num container descartável, conferindo a contagem de linhas das tabelas principais.
- O Redis não precisa de backup externo: os jobs são reconstruíveis a partir do banco (o banco é a fonte da verdade).

### 11.9 Deploy (CI simples)
1. **GitHub Actions** no push para `main`: lint e testes, build do `web` (artefato estático) e build da imagem do `server`, publicada no GitHub Container Registry.
2. Um passo de deploy via SSH na VPS:
   ```bash
   cd /opt/mkt/infra
   export APP_VERSION=<sha do commit>
   docker compose pull
   docker compose run --rm api node dist/db/migrate.js     # migrations antes de subir
   docker compose up -d --remove-orphans
   ```
3. O build do `web` é sincronizado para `infra/web-dist/` (rsync), e o Caddy serve sem reiniciar.
4. **Rollback:** `APP_VERSION=<sha anterior> docker compose up -d`.
5. Alternativa sem escrever CI: **Coolify** ou **Dokploy** instalados na VPS fazem build e deploy a partir do Git, com interface web.

### 11.10 Checklist de hardening da VPS
- [ ] Ubuntu LTS atualizado; `unattended-upgrades` ligado.
- [ ] Usuário não-root com sudo; **SSH só por chave**, `PermitRootLogin no`, porta SSH alterada (opcional).
- [ ] Firewall (UFW e firewall do painel Hostinger): liberar só **22, 80, 443**.
- [ ] `fail2ban` para SSH.
- [ ] Docker com rotação de logs (já no Compose) e `docker system prune` semanal.
- [ ] Swap de 2–4 GB (evita OOM em pico de FFmpeg).
- [ ] Monitorar no Uptime Kuma: `/health` da API, **"último ciclo do dispatcher < 2 min"** (endpoint `/health/scheduler`), tamanho das filas do BullMQ e disco < 80%.
- [ ] Alertas do Uptime Kuma para Telegram, e-mail ou WhatsApp.
- [ ] Sentry no front e no back.

### 11.11 Riscos de ter um servidor só e mitigação

| Risco | Mitigação |
|---|---|
| VPS cai na hora de publicar | Banco como fonte da verdade: quando volta, o dispatcher recupera os atrasados (publica se o atraso for menor que X min, senão pede confirmação). Alerta imediato de queda |
| Transcode deixa a API lenta | Processos separados com limites de CPU; fila de mídia com concorrência 1–2 |
| Disco cheio | Mídia no R2; logs rotacionados; alerta em 80% |
| Perda de dados | Backup diário off-site + snapshot semanal + teste de restauração |
| Renovação cara | Calcule pelo preço de renovação; o Compose é portátil para qualquer VPS (Hetzner, Contabo, DigitalOcean) |

### 11.12 Caminho de crescimento (sem reescrever código)
1. **VPS única** (MVP).
2. **Postgres numa 2ª VPS** ou num banco gerenciado, com backups automáticos e réplica.
3. **Workers numa 3ª VPS**: mesma imagem, apontando para o mesmo Postgres e Redis.
4. Mais réplicas da `api` atrás de um load balancer; o `scheduler` continua único (ou com lock distribuído no Redis/Postgres).
5. Só então pensar em Kubernetes ou serviços gerenciados.

### 11.13 Ajuste no roadmap (seção 10.4)
Inclua na **Fase 1 (Fundação)**: provisionamento da VPS, Compose, Caddy, CI de deploy, backup e monitoramento. Isso leva cerca de 3–5 dias a mais e evita retrabalho perto do lançamento.
