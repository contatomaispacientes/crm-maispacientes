# Colaboração (collab) na Meta: Facebook e Instagram

> Verificação da spec 16, tarefa 5 (COL-05.1) · 23/12/2026 · Fonte: documentação oficial em developers.facebook.com (Graph API v27.0, a versão atual nas páginas consultadas). Nenhuma API de produção foi chamada.

Legenda: **[oficial]** = confirmado na documentação oficial da Meta (link ao lado) · **[não oficial]** = relato de fórum, de intermediário ou dedução, ainda não confirmado.

## Conclusão

- **Facebook, Reels de Página: SIM, suportado oficialmente.** O guia oficial de publicação de Reels tem a seção "Invite a collaborator": depois de criar o Reel, `POST /{video-id}/collaborators` com `target_id` = id da Página colaboradora. O status do convite é lido em `GET /{video-id}/collaborators` (`Accepted`, `Declined`, `Pending`). Link principal: <https://developers.facebook.com/docs/video-api/guides/reels-publishing>.
  - **Não é um parâmetro do `video_reels`.** O convite é uma chamada separada, na edge `collaborators` do vídeo, depois de criado (fase `start` já devolve o `video_id`).
  - Falta só a prova prática com a Pagina Teste (roteiro abaixo). Até lá, a conclusão vale "confirmado na documentação, não testado".
- **Facebook, post comum de Página (feed, foto, vídeo fora de Reels): NÃO.** A referência de `/{page-id}/feed` não tem parâmetro de colaborador **[oficial, pela ausência]**: <https://developers.facebook.com/docs/graph-api/reference/page/feed>. A Ayrshare diz o mesmo **[não oficial]**: <https://www.ayrshare.com/apis/post/social-networks/facebook>.
- **Consequência para a spec 16:** COL-05.2 passa a valer em princípio, mas depende de um formato novo (Reel no Facebook, hoje inexistente: os vídeos vão para `/{page}/videos`). Conforme a tarefa 6, isso vira uma spec curta ou extensão. Até o Reel do Facebook existir, a nota de COL-05.3 continua na tela para os formatos atuais do Facebook.

## 1. Convite de colaborador em post de Página (feed, foto, vídeo)

- Não existe na Graph API. `POST /{page-id}/feed` aceita `message`, `link`, `place`, `tags`, `targeting`, `scheduled_publish_time` etc., sem colaborador **[oficial]** ([page/feed](https://developers.facebook.com/docs/graph-api/reference/page/feed)).
- O conteúdo de marca (`branded content`) é outra função, fora do escopo da spec 16.

## 2. Reels de Página com colaborador

Fonte: [Reels Publishing API](https://developers.facebook.com/docs/video-api/guides/reels-publishing) **[oficial]**.

| Item | O que diz a documentação |
| --- | --- |
| Endpoint | `POST /{video-id}/collaborators` (v27.0) |
| Parâmetro | `target_id` = id da Página do colaborador ("for New Page Experience, use the delegate Page ID") |
| Quantos | Um `target_id` por chamada. A página não fixa um teto por Reel; o limite documentado é por Página que convida |
| Tipo de colaborador | Só Página do Facebook ("You can only publish Reels to other Facebook Pages"); perfil pessoal não aparece |
| Limite | 10 convites por Página por 24 h |
| Quando | Depois de o vídeo existir (`video_id` da fase `start`). Se o Reel já está publicado, ao aceitar ele aparece na hora na Página do colaborador; senão, aparece quando o Reel for publicado na sua Página |
| Resposta | JSON com sucesso, id do colaborador e `invitation_link`; o colaborador também é notificado |
| Token | Token da Página que publica (o exemplo usa "your-page-access-token") |
| Permissões | A seção de colaborador não lista permissões próprias. Valem as do Reel: `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` |

Observações:
- O exemplo da leitura de status usa `curl -X POST`, mas o texto diz `GET`. Usar `GET` e confirmar no teste.
- A Ayrshare relata que a Meta às vezes recusa o convite sem avisar **[não oficial]**.

## 3. Status do convite no Facebook

- `GET /{video-id}/collaborators` com token da Página (ou de usuário) → `invite_status` = `Accepted`, `Declined` ou `Pending` **[oficial]** ([Reels Publishing API](https://developers.facebook.com/docs/video-api/guides/reels-publishing)).
- Os demais campos da resposta (id, nome) não aparecem detalhados. Anotar o formato real no teste.

## 4. Requisitos de publicação de Reels de Página (resumo para a implementação)

Fonte: [Reels Publishing API](https://developers.facebook.com/docs/video-api/guides/reels-publishing) **[oficial]**.

- **Acesso:** token de Página de um usuário com a tarefa `CREATE_CONTENT` na Página. Permissões `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Reel só em Página e só com público "Público".
- **Fase 1, `start`:** `POST /{page-id}/video_reels` com `upload_phase=start` → `video_id` e `upload_url`.
- **Fase 2, upload:** `POST https://rupload.facebook.com/video-upload/{video-id}` com os cabeçalhos `Authorization: OAuth {token}`, `offset` (0) e `file_size` (bytes); corpo binário `application/octet-stream`. Também aceita o cabeçalho `file_url` para arquivo hospedado: o host precisa aceitar o user agent `facebookexternalhit/1.1`, e URLs do fbcdn são recusadas. Para nós (R2 com URL pré-assinada, ADR-006) as duas opções servem. A retomada usa o `offset` = `bytes_transfered` do status.
- **Status do processamento:** `GET /{video-id}?fields=status` → `uploading_phase`, `processing_phase`, `publishing_phase`, `video_status` (`uploading`, `upload_complete`, `processing`, `ready`, `upload_failed`, `expired`, `error`).
- **Fase 3, `finish`:** `POST /{page-id}/video_reels` com `video_id`, `upload_phase=finish` (o texto diz `complete` e a tabela diz `{start,finish}`; o exemplo usa `finish`) e `video_state` = `PUBLISHED`, `DRAFT` ou `SCHEDULED`. Opcionais: `description` (aceita hashtags), `title`, `scheduled_publish_time` (de 10 min a 29 dias, com `SCHEDULED`), `is_ai_generated`, `place`.
- **Vídeo:** .mp4 recomendado; 9:16; 1080×1920 recomendado (mínimo 540×960); 24 a 60 fps fixos, progressivo; **3 a 90 s**; H.264/H.265 (VP9 e AV1 também), 4:2:0, GOP fechado de 2 a 5 s; áudio AAC-LC 48 kHz estéreo ≥ 128 kbps. Tamanho máximo do arquivo não documentado.
- **Limite:** 30 Reels publicados pela API por Página em 24 h (janela móvel), conferido no `POST /{page-id}/video_reels`. A Meta recomenda o app também aplicar o limite, principalmente nos agendados.
- **Para o nosso motor:** publicar com `video_state=PUBLISHED` no horário (o dispatcher já controla o horário), guardar `video_id` em `publish_state_enc` para retomar (idempotência da spec 02), e convidar o colaborador logo depois do `start` ou do `finish`. Se o convite falhar depois do Reel publicado, o post continua publicado: o convite falho vira status, não falha do destino (decidir na spec curta).

## 5. Instagram: `collaborators` (apoio à tarefa 3)

### Criação do container — `POST /{ig-user-id}/media`
Fonte: [IG User Media](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) **[oficial]**.
- Descrição: "For Feed image, Reels and Carousels only. A list of up to 3 instagram usernames as collaborators on an ig media." **Limite 3** na criação. "Not supported for Stories."
- No carrossel, o parâmetro vai no container pai (a sintaxe de carrossel e de reel usa `<COLLABORATOR_USERNAMES>`).
- **Formato do valor:** a documentação não define com rigor. O único exemplo é `collaborators=['username1','username2']` (lista entre colchetes). **Recomendação [não oficial]:** enviar uma lista JSON, `["usuario1","usuario2"]`, que é o formato que a Graph API aceita para parâmetros do tipo lista. A seção 3.1 da spec fala em "lista separada por vírgula"; isso **não** tem respaldo na documentação e deve ser trocado pela lista JSON, ou conferido no sandbox antes.
- Não há restrição de tipo de conta escrita nessa página. A leitura (abaixo) diz que só voltam as contas que ativaram a marcação de colaborador.

### Leitura do status — `GET /{ig-media-id}/collaborators`
Fonte: [IG Media Collaborators](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-media/collaborators) **[oficial]**.
- Permissões: `instagram_basic` e `pages_read_engagement` (com papel na Página pelo Business Manager: `ads_management` ou `ads_read`). O token tem de ser do usuário que criou a mídia.
- Resposta: `{ "data": [ { "id": "...", "username": "...", "invite_status": "Accepted" | "Pending" } ] }`.
  - `id`: id com escopo do app da conta convidada; `username`: @ da conta; `invite_status`: a tabela lista só **`Accepted`** e **`Pending`**. `Declined` **não** é documentado; o exemplo traz um erro de digitação ("Accpeted"). O mapeamento deve aceitar `Accepted`, `Pending` e `Declined` sem diferenciar maiúsculas, e tratar o resto, e o @ ausente, como `UNKNOWN`.
  - "Only IG users who have enabled collaborator tagging will be returned in the response": um @ que sumiu da resposta = `UNKNOWN` (já é a regra de COL-03.1).
- Limite na leitura: "Up to 5 Instagram accounts can be added as collaborators". Não bate com os 3 da criação; vale o menor (3) na nossa validação.
- Criar, alterar ou apagar colaboradores depois de criada a mídia: "not supported".

### Erros para colaborador inválido
- A [tabela oficial de erros](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/error-codes) **não** traz código de colaborador **[oficial, pela ausência]**.
- Relato de fórum: código **210**, subcódigo **2207066**, "User not visible", ao adicionar colaborador **[não oficial]** (fórum de desenvolvedores da Meta, busca "2207066 collaborator").
- Relato de um agendador de mercado (Metricool): com um @ inválido, o post sai **sem** o colaborador errado, sem erro **[não oficial]** (<https://help.metricool.com/en/article/1j9yv87>). Por isso a leitura do status (COL-03) é a única prova de que o convite foi feito.
- Relato de fórum: o post sai com colaboradores, mas o convidado não recebe aviso **[não oficial]** (<https://developers.facebook.com/community/threads/982260198150126/>). Isso confirma a dica de COL-01.4 e COL-03.2.
- **Sugestão para a tarefa 3:** mapear para `CONTENT_REJECTED` (COL-02.2) o código 210/2207066 e o código 100 cuja mensagem cita `collaborators`. Os casos reais vão para os fixtures depois do teste no sandbox.

## 6. Roteiro para o dono testar (modo de desenvolvimento, Graph API Explorer)

Pré-requisitos: o app da Meta em modo de desenvolvimento ([roteiro-app-meta.md](roteiro-app-meta.md)); você como administrador do app e da **Pagina Teste**; uma **segunda Página** sua, para ser a colaboradora; um vídeo .mp4 vertical 9:16, 1080×1920, de 5 a 30 s, com URL pública (ou envio local). Não cole tokens neste documento nem no chat.

**Facebook (Reel com colaborador)**
1. Abra o [Graph API Explorer](https://developers.facebook.com/tools/explorer/), escolha o app e, em "User or Page", gere o token com `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Depois troque para o **token da Pagina Teste**.
2. `GET me/accounts` (com o token de usuário) e anote o id da Pagina Teste e o da segunda Página.
3. `POST {id-pagina-teste}/video_reels` com `upload_phase=start` → anote o `video_id`.
4. Envio: no terminal, `POST https://rupload.facebook.com/video-upload/{video_id}` com os cabeçalhos `Authorization: OAuth <token da Página>` e `file_url: <url do vídeo>` (o Explorer não envia cabeçalhos próprios). Confira com `GET {video_id}?fields=status` até `video_status` = `ready` ou `upload_complete`.
5. `POST {id-pagina-teste}/video_reels` com `video_id`, `upload_phase=finish`, `video_state=PUBLISHED`, `description=Teste collab`.
6. `POST {video_id}/collaborators` com `target_id={id-segunda-pagina}`. Anote a resposta (deve vir `invitation_link`).
7. `GET {video_id}/collaborators`: deve vir `Pending`. Aceite o convite pela segunda Página (notificação ou `invitation_link`) e repita: deve vir `Accepted`. Confira se o Reel aparece nas duas Páginas.
8. Teste extra: repita o passo 6 **antes** do passo 5 (em outro vídeo) para saber se o convite funciona com o Reel ainda não publicado.
9. Anote neste documento (seção "Resultado do teste"): formato exato das respostas dos passos 6 e 7, mensagens de erro, se a notificação chegou. Apague o Reel de teste depois.

**Instagram (opcional, para a tarefa 3)**
1. Com um token que tenha `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`, `GET {id-pagina-teste}?fields=instagram_business_account` → id da conta do Instagram.
2. `POST {ig-user-id}/media` com `image_url=<url pública>`, `caption=Teste collab` e `collaborators=["<@ de uma segunda conta sua>"]`. Teste também `collaborators=<@>` sem colchetes e anote qual formato funciona.
3. `POST {ig-user-id}/media_publish` com `creation_id` → id da mídia.
4. `GET {ig-media-id}/collaborators` antes e depois de a segunda conta aceitar (Atividade → Convites de colaboração). Teste também recusar, para ver se aparece `Declined` ou se o @ some.
5. Repita o passo 2 com um @ inexistente e anote o código, o subcódigo e a mensagem do erro (ou se publicou sem o colaborador).

### Resultado do teste
_A preencher pelo dono._
