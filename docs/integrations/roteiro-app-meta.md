# Roteiro — app da Meta em modo de desenvolvimento (passo 3)

> 17/12/2026 · Passo 3 de `docs/plano-entrega-minima.md`.
> **Objetivo:** a equipe da agência conectar Páginas do Facebook e Instagrams profissionais que ela já administra, publicar e coletar métricas, sem esperar o App Review.
> **Tempo:** cerca de meio dia.
> **Quem faz:** um administrador do portfólio empresarial (Business Manager) da agência.

Os menus da Meta mudam com frequência. Se algum nome abaixo não bater com a tela, procure o equivalente e anote a diferença no fim deste arquivo.

## Antes de começar

- [ ] Ter acesso de **administrador total** ao portfólio empresarial da Mais Pacientes em business.facebook.com.
- [ ] Ter as Páginas e os Instagrams dos clientes do piloto **dentro do portfólio** (ou com acesso de parceiro), e o Instagram de cada cliente **vinculado à Página** dele. No recorte mínimo, o Instagram entra pelo caminho da Página.
- [ ] Ter a **conta pessoal do Facebook de cada pessoa da equipe** que vai conectar contas. Ela precisa de papel no app (passo 5).
- [ ] Páginas públicas no ar e com os dados preenchidos (passo 2 do plano):
  - https://crmsociais.maispacientes.ia.br/privacidade
  - https://crmsociais.maispacientes.ia.br/termos
  - https://crmsociais.maispacientes.ia.br/exclusao-de-dados

## 1. Conta de desenvolvedor
1. Entre em **developers.facebook.com** com a sua conta pessoal (a mesma que administra o portfólio).
2. Se pedir, conclua o cadastro de desenvolvedor: confirmação por telefone ou cartão.

## 2. Criar o app
1. **Meus apps → Criar app.**
2. Caso de uso: escolha a opção de **"Outro"** e, em seguida, o tipo **Empresa (Business)**. Se a tela pedir casos de uso, marque os de **gerenciar Páginas/Instagram** e **Login do Facebook para Empresas**.
3. **Nome do app:** o mesmo que vai em `platformAppName` nas páginas legais (ex.: "CRM Sociais Mais Pacientes"). É esse nome que o cliente vê ao conectar e ao remover o app.
4. **E-mail de contato:** um e-mail da agência.
5. **Portfólio empresarial:** a Mais Pacientes. É importante: o app tem de pertencer ao portfólio, não à sua conta pessoal.

## 3. Configurações básicas do app
Em **Configurações do app → Básico**:
- [ ] **Domínios do app:** `crmsociais.maispacientes.ia.br`
- [ ] **URL da Política de Privacidade:** `https://crmsociais.maispacientes.ia.br/privacidade`
- [ ] **URL dos Termos de Serviço:** `https://crmsociais.maispacientes.ia.br/termos`
- [ ] **Exclusão de dados do usuário:** escolha "URL de instruções de exclusão de dados" e informe `https://crmsociais.maispacientes.ia.br/exclusao-de-dados`
- [ ] **Ícone do app:** 1024×1024, logo da agência.
- [ ] **Categoria:** Negócios e páginas (ou a mais próxima).
- [ ] Anote o **ID do app** e clique em **Mostrar** na **Chave secreta do app**. Não mande a chave por chat nem por e-mail (ver passo 7).

Deixe o app em **modo de desenvolvimento**, que é o padrão. Não mude para "Ativo" agora.

## 4. Produto "Login do Facebook para Empresas"
1. **Adicionar produto → Login do Facebook para Empresas → Configurar.**
2. Em **Configurações**:
   - [ ] **Login OAuth do cliente:** ativado
   - [ ] **Login OAuth da Web:** ativado
   - [ ] **Forçar HTTPS:** ativado
   - [ ] **Usar modo estrito para URIs de redirecionamento:** ativado
   - [ ] **URIs de redirecionamento do OAuth válidos** (as duas, exatamente assim):
     - `https://crmsociais.maispacientes.ia.br/api/v1/oauth/meta-facebook/callback`
     - `https://crmsociais.maispacientes.ia.br/api/v1/oauth/meta-instagram/callback`
3. Em **Configurações (Configurations) → Criar configuração**, crie a **configuração 1, Facebook**:
   - **Nome:** `crmsociais — Páginas e Instagram`
   - **Variação do login:** Geral
   - **Tipo de token:** **Token de acesso do usuário**
   - **Ativos:** Páginas e contas do Instagram
   - **Permissões**, marque todas:
     - Facebook: `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`, `read_insights`, `business_management`, `pages_manage_engagement`
     - Instagram: `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`
   - Salve e anote o **ID da configuração**: vai em `META_FACEBOOK_CONFIG_ID`.
4. **Configuração 2, Instagram sem Página (opcional no piloto):** o caminho "Instagram Login Compatible" do ADR-019. Ele só serve para clientes com Instagram **sem** Página. Se todos os clientes do piloto têm Página, pule e deixe `META_INSTAGRAM_CONFIG_ID` vazio: o botão desse caminho simplesmente não aparece. Se quiser já criar:
   - **Variação do login:** Instagram Login Compatible
   - **Tipo de token:** token de usuário do sistema, **sem expiração**
   - **Permissões:** `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`
   - Anote o ID: vai em `META_INSTAGRAM_CONFIG_ID`.

As permissões aparecem na tela só depois que os produtos ou casos de uso correspondentes estão no app. Se alguma não estiver na lista, adicione o produto ou caso de uso que a tela sugerir (ex.: "API do Instagram" ou "API de Páginas") e volte.

## 5. Papéis no app (quem pode conectar sem App Review)
Em **Funções do app → Funções**:
- [ ] Adicione como **Testador** (ou Desenvolvedor) cada pessoa da equipe que vai conectar contas, pela conta pessoal do Facebook dela.
- [ ] Cada pessoa precisa **aceitar o convite** em developers.facebook.com/requests (ou na notificação do Facebook).
- [ ] Cada pessoa precisa também ter acesso às Páginas e aos Instagrams dos clientes no portfólio (tarefas "Criar conteúdo", "Gerenciar mensagens e comunidade" e "Ver insights", ou controle total).

No modo de desenvolvimento, **só quem tem papel no app** consegue autorizar. Cliente que não tem papel no app não consegue conectar pelo convite. Isso só muda com o App Review (passo 6 do plano).

## 6. Versão da Graph API
- [ ] Em **Configurações do app → Avançado**, veja a **versão da API** (ex.: `v24.0`). Anote: vai em `META_GRAPH_VERSION`. Vazio usa a versão padrão do código.

## 7. Passar as credenciais para a VPS (comigo, ao vivo)
Os valores **não** passam por chat, e-mail nem Git. Na VPS, em `/opt/crmsociais/infra/app.env` (arquivo com `chmod 600`), preencher:

```
META_APP_ID=<ID do app>
META_APP_SECRET=<chave secreta>
META_GRAPH_VERSION=<ex.: v24.0, ou vazio>
META_FACEBOOK_CONFIG_ID=<ID da configuração 1>
META_INSTAGRAM_CONFIG_ID=<ID da configuração 2, ou vazio>
```

Depois, em `/opt/crmsociais/infra`:

```
export APP_VERSION=$(cat .current-version)
docker compose up -d api worker scheduler
docker compose ps        # os três "healthy"
```

Se o app não subir, a mensagem de validação das variáveis diz qual está faltando ou com formato errado (ex.: `META_APP_ID obrigatória junto com META_FACEBOOK_CONFIG_ID`).

## 8. Primeira conferência (5 minutos)
1. Entre no crmsociais com uma pessoa que tem papel no app → uma sub-conta de teste → **Contas → Conectar rede → Facebook**.
2. A tela da Meta deve mostrar o nome do app e pedir as permissões. Escolha **uma Página da própria agência** com Instagram vinculado.
3. De volta ao crmsociais, selecione a Página e o Instagram. Os dois devem aparecer como conectados, com a validade do acesso.

Se der erro, anote a mensagem e o horário. Os logs da api mostram o motivo, sem o token.

Daqui em diante seguem os roteiros do passo 4 do plano: `docs/testes/conexoes-sandbox.md`, `publicacao-sandbox.md`, `composer-sandbox.md` e `metricas-sandbox.md`. Use só contas da agência até a validação terminar.

## Erros comuns
| Sintoma | Causa provável |
| --- | --- |
| "URL bloqueada: o redirecionamento falhou…" | URI de redirecionamento diferente da cadastrada (barra no fim, `http`, outro domínio) |
| "Este app não está disponível" / "app em desenvolvimento" | A pessoa não tem papel no app ou não aceitou o convite |
| Conecta, mas a Página não aparece | A pessoa não tem a Página no portfólio, ou a Página não foi marcada na tela de ativos da Meta |
| Página aparece, Instagram não | Instagram não é profissional ou não está vinculado à Página |
| "Permissões que faltaram" no retorno | Alguma permissão desmarcada na tela da Meta ou ausente da configuração 1 |

## Diferenças encontradas na tela (preencher)
| Data | Passo | O roteiro diz | A tela mostrou |
| --- | --- | --- | --- |
| | | | |
