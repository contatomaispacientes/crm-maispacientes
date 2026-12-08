# 01 — Conexões com redes sociais · Requisitos

> Status: **Aprovado** · Prefixo: `CON` · Depende de: 00 (Fundação) · Marco: M2

## Contexto

A agência só publica e mede o que estiver conectado. Este módulo liga as contas de Instagram, Facebook, TikTok e YouTube de cada cliente à sua sub-conta, mantém essas conexões saudáveis e deixa o próprio cliente conectar as contas por um link, sem login.

Atende principalmente o **O4 (conexões sempre saudáveis)**: validade do token visível, renovação automática, aviso antes de vencer e convite ao cliente. Também sustenta o **O3** (cada conta pertence a uma única sub-conta, com isolamento total) e é pré-requisito do motor de agendamento (spec 02) e da coleta de métricas (spec 04).

Desenho de referência: seções 3.1 a 3.3 de `docs/reference/spec-gestao-marketing-crm.md` (grant ≠ conta, `state` assinado, convite ao cliente, ciclo de vida do token). Escopos por plataforma: `docs/integrations/revisoes-plataformas.md`.

**Entrega em fases dentro desta spec:** Instagram e Facebook primeiro (marco M2), TikTok e YouTube em seguida. Os requisitos valem para as quatro redes; a ordem fica no `tasks.md`. TikTok e YouTube não são prioridade agora: a implementação segue com as contas de teste liberadas nos apps (sandbox) até o audit do TikTok e a verificação do Google saírem, e o M2 fecha com Instagram e Facebook.

## Fora de escopo

- Publicar, agendar e reter posts (spec 02). Esta spec só define que uma conta desconectada ou que precisa reconectar **não recebe publicações**.
- Coletar métricas e sincronizar publicações nativas (spec 04).
- Inbox de comentários e DMs, webhooks de comentários e menções.
- LinkedIn, Google Business Profile, Threads, Pinterest e Bluesky (depois do MVP).
- Grupos de contas e seleção de contas no composer (spec 03).
- Painel consolidado de saúde das conexões de todas as sub-contas (spec 07).
- O processo de App Review, audit e verificação nas plataformas (Fase 0, fora do código).

## Requisitos

### CON-01 — Conectar uma rede pela sub-conta

**História:** Como social media (MANAGER), quero conectar uma rede do cliente pela tela de contas da sub-conta, para poder agendar e medir os posts dela.

**Critérios de aceite**
- CON-01.1 — QUANDO um MANAGER escolher conectar uma rede, o sistema DEVE enviá-lo à tela de consentimento oficial da plataforma, pedindo os escopos de publicação **e** de métricas dessa rede.
- CON-01.2 — QUANDO a plataforma devolver a autorização, o sistema DEVE guardar o acesso obtido (grant) ainda **sem criar contas** e mostrar a lista de contas disponíveis nesse acesso (Páginas, perfis profissionais do Instagram, perfil do TikTok, canais do YouTube), com nome, foto e tipo.
- CON-01.3 — QUANDO o MANAGER confirmar a seleção, o sistema DEVE criar uma conta conectada para cada item escolhido, na sub-conta de origem do fluxo, com status `ACTIVE`.
- CON-01.4 — O sistema DEVE marcar na lista de seleção as contas já conectadas nesta sub-conta e as que não podem ser escolhidas, com o motivo (já em outra sub-conta, tipo não suportado).
- CON-01.5 — SE a pessoa negar o consentimento ou cancelar na plataforma, ENTÃO o sistema DEVE voltar à tela de contas sem criar nada e explicar que a conexão foi cancelada (código `OAUTH_DENIED`).
- CON-01.6 — SE a pessoa conceder só parte dos escopos pedidos, ENTÃO o sistema DEVE recusar a conexão e dizer quais permissões faltam (código `OAUTH_SCOPES_MISSING`).
- CON-01.7 — SE o acesso não tiver nenhuma conta elegível, ENTÃO o sistema DEVE informar o motivo provável da rede (ex.: Instagram pessoal, Página sem permissão de administração) sem criar contas (código `NO_ELIGIBLE_ACCOUNTS`).
- CON-01.8 — SE a seleção não for confirmada em até 30 minutos depois da autorização, ENTÃO o sistema DEVE descartar o grant pendente e pedir uma nova conexão (código `OAUTH_GRANT_EXPIRED`).
- CON-01.9 — SE a plataforma falhar ou ficar indisponível durante o fluxo, ENTÃO o sistema DEVE abortar sem estado parcial e permitir tentar de novo (código `PLATFORM_UNAVAILABLE`).

### CON-02 — Tipos de conta e caminhos por rede

**História:** Como social media, quero conectar exatamente os tipos de conta que a agência atende, para não descobrir só na hora de publicar que a conta não serve.

**Critérios de aceite**
- CON-02.1 — O sistema DEVE aceitar: **Facebook** — Páginas em que a pessoa tem permissão para publicar; **Instagram** — contas profissionais (Business ou Creator); **TikTok** — o perfil da pessoa que autorizou; **YouTube** — os canais da conta Google que autorizou.
- CON-02.2 — O sistema DEVE oferecer dois caminhos para o Instagram: pelo login do Facebook (contas vinculadas a uma Página, trazendo Página e Instagram no mesmo fluxo) e pelo caminho **sem Página** (contas profissionais do portfólio empresarial do cliente, com login pelo Instagram ou pelo Facebook).
- CON-02.3 — QUANDO o caminho pelo Facebook trouxer Páginas com Instagram vinculado, o sistema DEVE listar Página e Instagram como itens separados, para o MANAGER escolher um, outro ou os dois.
- CON-02.4 — SE a conta escolhida for de um tipo não suportado (ex.: Instagram pessoal), ENTÃO o sistema DEVE recusá-la com a instrução de como torná-la elegível (código `ACCOUNT_TYPE_NOT_SUPPORTED`).
- CON-02.5 — ONDE a mesma conta do Instagram for conectada pelos dois caminhos, o sistema DEVE tratá-la como **uma conta só** (mesma identidade externa), atualizando o acesso em vez de duplicar.

### CON-03 — Uma conta externa, uma sub-conta

**História:** Como dono da agência, quero que cada conta de rede pertença a um único cliente, para não publicar duas vezes nem somar métricas em dobro.

**Critérios de aceite**
- CON-03.1 — O sistema DEVE garantir que uma conta externa (rede + identificador externo) esteja conectada em no máximo uma sub-conta da agência, com estado diferente de `DISCONNECTED`.
- CON-03.2 — SE o MANAGER tentar conectar uma conta já conectada em outra sub-conta, ENTÃO o sistema DEVE recusar (código `ACCOUNT_ALREADY_CONNECTED`) **sem revelar** o nome da outra sub-conta a quem não tem acesso a ela.
- CON-03.3 — ONDE quem conecta tiver acesso às duas sub-contas, o sistema DEVE informar em qual sub-conta a conta está conectada.
- CON-03.4 — QUANDO uma conta `DISCONNECTED` for conectada em outra sub-conta, o sistema DEVE permitir, e o histórico da conta antiga DEVE continuar só na sub-conta antiga.

### CON-04 — Lista de contas e validade

**História:** Como qualquer pessoa com acesso à sub-conta, quero ver as contas conectadas, o estado e quantos dias faltam para o acesso vencer, para reconectar antes que um post falhe.

**Critérios de aceite**
- CON-04.1 — O sistema DEVE listar as contas da sub-conta com rede, tipo, nome, foto, status (`ACTIVE`, `NEEDS_REAUTH`, `DISCONNECTED`), data da conexão, quem conectou e, quando a rede informar, **validade em dias**.
- CON-04.6 — A lista principal DEVE incluir as contas `DISCONNECTED`, e cada status DEVE ter um indicador visual próprio (ícone e texto, não só cor): conectada, precisa reconectar e desconectada.
- CON-04.2 — ONDE a rede não tiver data de expiração (acesso que se renova sozinho), o sistema DEVE mostrar "renovação automática" em vez de dias.
- CON-04.3 — O sistema DEVE destacar as contas com validade de 7 dias ou menos e as contas `NEEDS_REAUTH`, com a ação de reconectar visível para quem pode reconectar.
- CON-04.4 — A foto da conta DEVE ser servida pelo storage do sistema, nunca pelo CDN da rede (ADR-006).
- CON-04.5 — MANAGER, EDITOR e VIEWER DEVEM ver a lista; só o MANAGER (e OWNER/ADMIN, que atuam como MANAGER) DEVE ver as ações de conectar, reconectar, desconectar e convidar.

### CON-05 — Renovação e detecção de acesso inválido

**História:** Como social media, quero que o sistema renove os acessos sozinho e perceba logo quando um acesso deixa de valer, para não perder horário de publicação.

**Critérios de aceite**
- CON-05.1 — O sistema DEVE renovar automaticamente, antes de vencer, todo acesso que a rede permitir renovar sem a pessoa.
- CON-05.2 — QUANDO uma renovação falhar por erro temporário da plataforma, o sistema DEVE tentar de novo com espera crescente, sem mudar o status da conta enquanto o acesso ainda for válido.
- CON-05.3 — QUANDO a plataforma indicar acesso revogado, senha trocada, permissão removida ou acesso vencido, o sistema DEVE marcar a conta como `NEEDS_REAUTH` e registrar o motivo legível.
- CON-05.4 — ENQUANTO uma conta estiver `NEEDS_REAUTH` ou `DISCONNECTED`, o sistema NÃO DEVE usá-la para publicar nem coletar métricas.
- CON-05.5 — O sistema DEVE verificar diariamente a saúde de cada conta `ACTIVE` (acesso ainda aceito pela rede e escopos presentes), mesmo sem publicação no dia.

### CON-06 — Avisos de validade e de reconexão

**História:** Como MANAGER e como dono da agência, quero ser avisado antes de um acesso vencer e quando ele deixar de valer, para reconectar a tempo.

**Critérios de aceite**
- CON-06.1 — O sistema DEVE mostrar um banner na sub-conta enquanto houver conta `NEEDS_REAUTH` ou com validade de 7 dias ou menos, com link para reconectar.
- CON-06.2 — QUANDO faltarem 7 dias e depois 1 dia para um acesso vencer sem renovação automática, o sistema DEVE enviar e-mail aos MANAGERs da sub-conta e aos OWNER/ADMIN ativos da agência.
- CON-06.3 — QUANDO uma conta passar a `NEEDS_REAUTH`, o sistema DEVE enviar e-mail aos mesmos destinatários, com o motivo e o link de reconexão.
- CON-06.4 — O sistema DEVE enviar cada aviso **uma vez** por conta e por marco (7 dias, 1 dia, reconexão necessária), mesmo com reinícios e várias instâncias.
- CON-06.5 — QUANDO a conta voltar a `ACTIVE`, o sistema DEVE retirar o banner e rearmar os avisos para o próximo vencimento.

### CON-07 — Reconectar

**História:** Como MANAGER, quero reconectar uma conta sem perder nada do que já existe nela, para que os posts e as métricas continuem.

**Critérios de aceite**
- CON-07.1 — QUANDO o MANAGER reconectar uma conta e a plataforma devolver a **mesma** conta externa, o sistema DEVE atualizar o acesso, voltar o status para `ACTIVE` e manter o mesmo registro (posts, métricas e configurações).
- CON-07.2 — SE a autorização da reconexão não incluir a conta que se queria reconectar, ENTÃO o sistema DEVE manter a conta como estava e explicar que foi usado outro login (código `RECONNECT_ACCOUNT_MISMATCH`).
- CON-07.3 — QUANDO uma conta `DISCONNECTED` for conectada de novo na mesma sub-conta, o sistema DEVE reaproveitar o registro antigo, com o histórico.

### CON-08 — Desconectar

**História:** Como MANAGER, quero desconectar uma conta que o cliente não usa mais, sem apagar o histórico dela.

**Critérios de aceite**
- CON-08.1 — QUANDO o MANAGER desconectar uma conta, o sistema DEVE pedir confirmação informando quantos posts futuros estão agendados para ela.
- CON-08.2 — QUANDO confirmado, o sistema DEVE marcar a conta como `DISCONNECTED`, apagar os tokens dela, tentar revogar o acesso na plataforma quando a rede permitir, e manter posts, métricas e o registro da conta.
- CON-08.3 — QUANDO uma conta for desconectada, os posts futuros destinados a ela NÃO DEVEM ser publicados e DEVEM ficar retidos aguardando reconexão (o comportamento da retenção é definido na spec 02).
- CON-08.4 — SE a revogação na plataforma falhar, ENTÃO o sistema DEVE concluir a desconexão do mesmo jeito e registrar a falha.
- CON-08.5 — QUANDO o último vínculo de um grant com contas ativas for desconectado, o sistema DEVE apagar o grant.

### CON-09 — Convite para o cliente conectar

**História:** Como MANAGER, quero mandar ao médico um link para ele mesmo conectar as contas dele, para não precisar da senha das redes do cliente.

**Critérios de aceite**
- CON-09.1 — QUANDO o MANAGER criar um convite, o sistema DEVE pedir as redes que o cliente poderá conectar (ao menos uma) e a validade em dias, e gerar um link único.
- CON-09.6 — A validade do convite DEVE ser escolhida pelo MANAGER entre **1 e 30 dias**, com **7 dias** como padrão.
- CON-09.7 — SE a validade pedida estiver fora desse intervalo, ENTÃO o sistema DEVE recusar o convite (código `VALIDATION_ERROR`).
- CON-09.2 — O link DEVE conter um token secreto de alta entropia; o sistema DEVE guardar só o hash dele e mostrar o link completo **uma única vez**, na criação.
- CON-09.3 — O sistema DEVE listar os convites da sub-conta com redes, criador, criação, expiração, estado (`ACTIVE`, `EXPIRED`, `REVOKED`) e quantas contas foram conectadas por ele.
- CON-09.4 — QUANDO o MANAGER revogar um convite, o sistema DEVE invalidá-lo na hora.
- CON-09.5 — O convite DEVE poder ser usado várias vezes até expirar ou ser revogado (o cliente pode conectar uma rede de cada vez).

### CON-10 — Página pública do convite

**História:** Como cliente (médico), quero abrir o link, entrar na minha rede e escolher quais contas a agência vai gerenciar, sem criar login.

**Critérios de aceite**
- CON-10.1 — QUANDO alguém abrir um convite válido, o sistema DEVE mostrar o nome da agência e do cliente (sub-conta), as redes liberadas e o que a agência poderá fazer (publicar e ler métricas), sem exigir login no sistema.
- CON-10.2 — QUANDO o cliente autorizar uma rede pelo convite, o sistema DEVE seguir o mesmo fluxo de CON-01 e CON-02, gravando as contas **na sub-conta do convite**, com o convite registrado como origem.
- CON-10.3 — A página pública NÃO DEVE mostrar outras contas, posts, usuários nem dados da sub-conta além do nome, e NÃO DEVE permitir desconectar contas.
- CON-10.4 — SE o convite não existir, tiver expirado ou sido revogado, ENTÃO o sistema DEVE mostrar a mesma mensagem genérica de link inválido, sem dizer qual dos casos (código `INVITE_INVALID`).
- CON-10.5 — SE o convite expirar ou for revogado no meio do fluxo, ENTÃO o sistema DEVE recusar a gravação das contas (código `INVITE_INVALID`).
- CON-10.6 — QUANDO o cliente terminar, o sistema DEVE mostrar uma confirmação com as contas conectadas.
- CON-10.7 — QUANDO contas forem conectadas por um convite, o sistema DEVE enviar e-mail a quem criou o convite, com a sub-conta, a rede e o nome das contas conectadas (um e-mail por confirmação de seleção). SE quem criou o convite estiver inativo, ENTÃO o e-mail DEVE ir aos MANAGERs da sub-conta.

### CON-11 — Segurança do fluxo de autorização

**História:** Como dono da agência, quero que nenhuma conexão caia na sub-conta errada nem possa ser forjada, para manter o isolamento entre clientes.

**Critérios de aceite**
- CON-11.1 — O sistema DEVE amarrar cada fluxo de autorização à sub-conta, à pessoa (ou ao convite) e à rede de origem por um `state` assinado, de uso único e válido por no máximo 15 minutos.
- CON-11.2 — SE o retorno da plataforma vier com `state` ausente, inválido, vencido ou já usado, ENTÃO o sistema DEVE recusar sem trocar o código por token (código `OAUTH_STATE_INVALID`).
- CON-11.3 — O sistema DEVE exigir que quem confirma a seleção seja quem iniciou o fluxo (ou o mesmo convite); SE não for, ENTÃO DEVE responder como recurso inexistente (404).
- CON-11.4 — Grant, conta e convite de outra sub-conta DEVEM responder 404, nunca 403 (regra da spec 00), e toda rota nova DEVE entrar na suíte de isolamento.
- CON-11.5 — Tokens de acesso e de renovação DEVEM ficar cifrados no banco e nunca DEVEM ser enviados ao front, registrados em log nem incluídos em auditoria.

### CON-12 — Estado das integrações da sub-conta

**História:** Como social media, quero um resumo do estado das conexões da sub-conta, para o app saber quando mostrar banner e o que fazer.

**Critérios de aceite**
- CON-12.1 — O sistema DEVE informar, por sub-conta, a contagem de contas por status e a lista das que precisam de ação (reconectar ou vencendo em até 7 dias), com o motivo.
- CON-12.2 — O resumo DEVE refletir mudanças de status em até 1 minuto.

### CON-13 — Auditoria

**História:** Como dono da agência, quero saber quem conectou, reconectou, desconectou ou convidou, para responder a qualquer dúvida do cliente.

**Critérios de aceite**
- CON-13.1 — O sistema DEVE registrar em auditoria: conexão, reconexão, desconexão, mudança para `NEEDS_REAUTH` (como ação do sistema), criação, revogação e uso de convite, com sub-conta, rede, conta externa e autor (usuário, convite ou sistema).
- CON-13.2 — A auditoria NÃO DEVE conter tokens, códigos de autorização nem o token do convite.

## Requisitos não funcionais

- CON-NF1 — Tokens cifrados com AES-256-GCM e chave fora do banco (mesma política do FND-NF3).
- CON-NF2 — Toda chamada às plataformas passa por um adapter por rede em `integrations/`; os testes automatizados usam adapters falsos, e dev usa apps e contas de teste (nunca contas de clientes).
- CON-NF3 — Rate limit em toda rota (início do fluxo, retorno, seleção, convites, página pública), com limite mais estrito na página pública do convite por IP.
- CON-NF4 — Do retorno da plataforma até a lista de seleção aparecer: p95 ≤ 3 s, excluído o tempo de resposta da plataforma.
- CON-NF5 — Renovação proativa começa com pelo menos 7 dias de antecedência do vencimento, ou no prazo que a rede permitir, se menor.
- CON-NF6 — Nenhuma conta `ACTIVE` com acesso já inválido por mais de 24 h sem ter virado `NEEDS_REAUTH` (garantido pela verificação diária do CON-05.5).
- CON-NF7 — Interface em pt-BR, incluindo a página pública do convite, acessível por teclado e leitor de tela (mesmo padrão da spec 00).

## Perguntas em aberto

- [x] Avisar quem criou o convite quando o cliente conectar? Sim (CON-10.7).
- [x] Validade do convite fixa ou variável? Variável, escolhida pelo MANAGER (CON-09.6). O intervalo de 1 a 30 dias e o padrão de 7 são proposta; confirmar na revisão.
- [x] Contas desconectadas na lista principal? Sim, com indicador visual de cada status (CON-04.6).
- [x] TikTok e YouTube: seguem com contas de teste até o audit e a verificação saírem; o M2 fecha com IG+FB (Contexto).
- [ ] Confirmar na documentação vigente de cada rede os escopos, a validade dos tokens e se há revogação por API (afeta CON-04.2, CON-05.1 e CON-08.2) — no design

## Changelog

| Data | Mudança |
| --- | --- |
| 07/12/2026 | Versão inicial. Decisões do dono: as 4 redes do MVP na mesma spec, com IG+FB primeiro; Instagram pelo login do Facebook e pelo login do Instagram; convite por link com expiração, sem senha, e redes escolhidas pela agência; uma conta externa em uma só sub-conta; avisos por e-mail a MANAGERs e OWNER/ADMIN com 7 e 1 dia; desconectar mantém histórico e retém os agendados; só MANAGER conecta e convida. |
| 07/12/2026 | Respostas às perguntas em aberto: e-mail ao criador do convite quando o cliente conecta (CON-10.7); validade do convite escolhida pelo MANAGER, 1 a 30 dias, padrão 7 (CON-09.1, CON-09.6, CON-09.7); desconectadas na lista principal com indicador de cada status (CON-04.6); TikTok e YouTube seguem em sandbox até a verificação. |
| 07/12/2026 | Aprovado pelo dono. |
| 08/12/2026 | CON-02.2: o caminho do Instagram sem Página deixa de ser o "Login do Instagram" (a Meta não o libera mais para apps novos) e passa a ser o Unified Login da Meta, que aceita login pelo Instagram ou pelo Facebook (ADR-019). Decisão do dono: trocar agora, antes do M2. Aprovado pelo dono. |
