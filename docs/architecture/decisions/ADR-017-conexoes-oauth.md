# ADR-017 — Conexões OAuth: retorno por redirecionamento, unicidade por reivindicação na agência, convite autocontido e revogação restrita

**Status:** Aceito · 07/12/2026 · Spec 01 (aceito com a aprovação do design)

## Contexto
A spec 01 liga contas de Instagram, Facebook, TikTok e YouTube às sub-contas. Quatro pontos não seguem direto da fundação:
1. A referência (Social Planner) abre o consentimento num popup e devolve o resultado por `postMessage`. A página pública do convite e o celular tornam o popup frágil (bloqueio de popup, abas no celular).
2. Uma conta externa só pode estar em uma sub-conta da agência (CON-03.1). Com RLS por sub-conta, a api não enxerga as contas das outras, e o cliente Prisma de sistema só pode ser usado pelo scheduler.
3. A página pública do convite não tem sessão: antes de achar o convite não há tenant no contexto, e sem tenant o RLS não devolve nada. O convite de usuário da spec 00 resolve isso com uma tabela de classe Sistema, mas o convite de conexão tem `location_id` e entraria na lista de exceções do `rls-coverage`.
4. Desconectar deve "tentar revogar o acesso na plataforma quando a rede permitir" (CON-08.2). Na Meta (`DELETE /{user}/permissions`) e no Google (`/revoke`), a revogação vale para a autorização inteira da pessoa no app, não para uma Página ou um canal. Uma pessoa da agência que conectou com o próprio login Páginas de vários clientes perderia todas.

## Decisão
1. **Redirecionamento de página inteira.** O start devolve a URL de consentimento; o callback (`/api/v1/oauth/:provider/callback`, público) sempre responde 302 para `/conexao/retorno`, e o front decide o destino pelo `sessionStorage` da aba. O `state` é `flowId + HMAC`; o fluxo (tenant, ator, provedor, verificador PKCE) fica no Redis por 15 min e é consumido com `GETDEL` (uso único).
2. **Tabela `social_account_claims`, classe Agência**, com PK `(agency_id, platform, external_id)`: uma linha por conta conectada (não `DISCONNECTED`). A checagem e a gravação acontecem na mesma transação da confirmação, sob o RLS de agência; o índice resolve corridas entre sub-contas.
3. **Token do convite autocontido**: `b64url(agencyId).b64url(locationId).segredo`. As rotas públicas abrem o contexto com os ids do token e buscam o hash do segredo sob o RLS. Ids trocados não acham nada e respondem `INVITE_INVALID`, como qualquer link inválido.
4. **Revogação só quando o token é exclusivo da conta desconectada** e o grant ficou sem contas. Hoje, só o TikTok (um grant = um perfil). Meta e Google: os tokens são apagados localmente e a auditoria registra `NOT_SUPPORTED`. O Instagram sem Página (Unified Login, ADR-019) não tem endpoint de revogação documentado.

## Consequências
- Nenhuma exceção nova no RLS e nenhum uso novo do cliente de sistema fora do scheduler.
- A pessoa sai do app durante o consentimento; o retorno precisa da mesma aba (o `sessionStorage` não passa para outra).
- Os ids da agência e da sub-conta aparecem no link do convite. Não são segredo e não dão acesso sem o segredo; o link fica mais longo (~89 caracteres no token).
- Na Meta e no Google, o app continua autorizado na conta da pessoa depois de desconectar. Ela remove o app nas configurações da rede, se quiser; a tela de desconexão explica isso.
- Se o modelo ganhar várias agências (fora de escopo hoje), a unicidade continua por agência; unicidade global seria outra decisão.
