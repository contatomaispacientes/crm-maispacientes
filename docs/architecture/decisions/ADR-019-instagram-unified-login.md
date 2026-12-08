# ADR-019 — Instagram sem Página pelo Unified Login da Meta

**Status:** Aceito · 08/12/2026 · Spec 01, tarefa 5 (aprovado pelo usuário)

## Contexto
O CON-02.2 pede um caminho para contas profissionais do Instagram sem Página do Facebook. O design previa a "Instagram API with Instagram Login" (Business Login for Instagram, `graph.instagram.com`). Ao começar a tarefa 5, a documentação vigente da Meta dizia que apps criados agora não podem configurar esse produto: as integrações antigas seguem sem data de fim, e novidades só saem na "Instagram API with Unified Login". O app da Meta do projeto ainda não existe.

## Decisão
O provedor `META_INSTAGRAM` passa a ser o Unified Login:
- mesmo app da Meta do Facebook, com uma segunda configuração do Login do Facebook para Empresas ("Instagram Login Compatible"); o consentimento leva `config_id`;
- o cliente entra pelo Instagram ou pelo Facebook; o token é de usuário de sistema de integração do portfólio empresarial do cliente, configurado sem expiração, sem renovação;
- as contas vêm de `/me/assigned_instagram_accounts`, com o mesmo id de conta do Instagram do caminho pelo Facebook (a conferir com uma conta real na tarefa 5);
- o nome do enum `META_INSTAGRAM` fica como está, para não exigir migration.

O Facebook (`META_FACEBOOK`) também passa a mandar `config_id` (configuração de token de usuário), como pede o Login do Facebook para Empresas em apps do tipo Business.

## Alternativas
- **Só o caminho pelo Facebook no MVP**: menos trabalho, mas o cliente sem Página teria de criar uma e vincular o Instagram.
- **Login do Instagram num app antigo**: só serviria se houvesse um app já configurado, e o produto não recebe mais novidades.

## Consequências
- Saem `INSTAGRAM_APP_ID`/`INSTAGRAM_APP_SECRET`; entram `META_FACEBOOK_CONFIG_ID` e `META_INSTAGRAM_CONFIG_ID`.
- O Unified Login não aceita usuários de teste: a validação manual usa uma conta profissional real do portfólio da agência, com quem tem papel no app. Conectar clientes sem papel no app exige Advanced Access (App Review) e o app em modo Live.
- O cliente precisa de acesso ao portfólio empresarial dono da conta (contas profissionais já têm um). O token cai se ele remover o app do portfólio ou mover a conta para outro portfólio: a verificação diária marca `NEEDS_REAUTH`.
- A API não informa se a conta é Business ou Creator; as contas entram como `INSTAGRAM_BUSINESS` nos dois caminhos.
