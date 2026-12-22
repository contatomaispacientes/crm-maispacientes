# Histórico das redes — conferências com contas de teste (spec 15, tarefa 7)

Feitas só com os apps de teste e contas da própria agência, nunca com contas de clientes. Conferem, com as quatro redes de verdade, o que os testes automáticos só provam com o adapter falso e com as respostas montadas a partir da documentação (`apps/server/test/fixtures/social/*/history*.json`): a lista de posts de cada rede, o mapa de formato, as capas, as métricas da importação, o histórico diário, os inscritos do YouTube, a detecção diária, o cancelamento e a reconexão.

**Estado: pendente.** Não bloqueia o merge. A importação real da Vila Gastro (20 posts no perfil) fica para depois do deploy e segue a seção "Conta real" no fim.

Pré-requisitos:
- As conferências das specs 01, 04 e 10 (`conexoes-sandbox.md`, `metricas-sandbox.md`), com os mesmos escopos: nenhum escopo novo (seção 2 da spec 15).
- Uma sub-conta de teste no ambiente de homologação (nunca em produção com cliente), com um MANAGER.
- Em cada rede, uma conta de teste com conteúdo **publicado direto na rede** (fora do CRM), de idades variadas:
  - **Instagram** (conta profissional): 1 foto, 1 carrossel, 1 Reel, 1 vídeo de feed (se a conta ainda permitir), 1 post com mais de 7 dias e 1 com menos de 7 dias; **se possível, 1 post feito antes de a conta virar profissional** (para o ⚠ do `2108006`); 1 story ativo (não deve entrar).
  - **Facebook** (Página): 1 texto, 1 foto, 1 álbum, 1 link, 1 vídeo; 1 post com mais de 7 dias.
  - **TikTok**: 3 vídeos públicos, 1 com mais de 7 dias.
  - **YouTube**: 2 vídeos públicos, 1 não listado, 1 privado e, se houver, 1 transmissão agendada (estes três últimos não devem entrar); o canal com Analytics habilitado (ao menos alguns dias com ganho ou perda de inscritos).
- Em cada conta, 1 post **publicado pelo CRM** antes da importação (spec 02), para conferir que ele é ignorado.

Como conferir: tela do CRM (Contas, Calendário, Estatísticas, composer) e o perfil aberto no app ou no Studio. Para ler o banco, só consultas de leitura no Postgres de homologação. **Não colar tokens, URLs de capa nem legendas inteiras neste arquivo nem em issues**; anotar só contagens, formatos, códigos e datas.

## 1. Conectar e importação automática (HIS-01.3)

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Conectar as quatro contas na sub-conta de teste (primeira vez) | Em Contas, cada conta mostra a linha "Histórico:" com "Na fila" ou "Importando", sem pedir nada; período de 12 meses | | |
| 2 | Esperar terminar (a tela atualiza sozinha a cada 5 s) | "Concluída" em cada conta, com encontrados, importados, ignorados, dias de histórico, início e fim | | |
| 3 | Anotar o tempo de cada importação (fim − início) e o número de posts | Abaixo de 60 min por conta (HIS-NF1); anotar o tempo por post | | |
| 4 | Logs do worker durante as importações | Nenhum token, legenda inteira nem URL de capa (HIS-05.6); só ids, contagens e o tipo do erro | | |

## 2. Contagem de posts: perfil × CRM

Para cada conta, contar os posts do período no perfil (sem stories, lives, anúncios nem posts de terceiros) e comparar com "posts encontrados".

| # | Rede | Posts no perfil (12 meses) | Encontrados | Importados | Ignorados | Confere? | Data |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Instagram | | | | (1 = o publicado pelo CRM) | | |
| 2 | Facebook | | | | | | |
| 3 | TikTok | | | | | | |
| 4 | YouTube (só públicos) | | | | | | |

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 5 | Story ativo do Instagram | Não entrou | | |
| 6 | Vídeo não listado, privado e transmissão agendada do YouTube | Não entraram | | |
| 7 | Post publicado pelo CRM antes da importação | Continua um só no calendário, com a legenda do CRM e sem o selo (HIS-02.2) | | |
| 8 | "Importar histórico" de novo na mesma conta (12 meses) | Importados 0, ignorados = encontrados; nada duplica (HIS-NF2) | | |

## 3. Formatos, legendas, datas e links (HIS-02.1, HIS-02.9)

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Formato de cada post (composer em modo leitura, aba da rede) | Mapa da seção 2: IG `REELS`→Reel, `CAROUSEL_ALBUM`→Carrossel, `IMAGE`→Foto, `VIDEO`→Vídeo; FB foto, vídeo, álbum→Carrossel, link→Link, sem anexo→Texto; TikTok e YouTube→Vídeo | | |
| 2 | ⚠ Facebook: anotar o `attachments.type` que a Página devolve para álbum, link e vídeo | Bate com o mapa (`album`, `share`/`link`, `video_inline`/`video_autoplay`); se vier outro valor, anotar | | |
| 3 | Dia e hora de cada post no calendário, no fuso da sub-conta | Iguais aos do perfil | | |
| 4 | Legenda | Igual à da rede; no YouTube, título + descrição | | |
| 5 | Selo "Publicado na rede" no calendário, na lista e no composer; "Ver na rede" | O link abre o post certo na rede | | |
| 6 | Composer de um post nativo | Somente leitura, sem "problemas para corrigir", sem agendar, publicar nem aprovação; categoria e tags editáveis | | |
| 7 | "Remover do CRM" num post nativo | Confirma com o texto de HIS-02.8; o post some do CRM e **continua na rede**; uma nova importação não o traz de volta (HIS-02.3) | | |

## 4. Capas (HIS-02.4, HIS-02.5)

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Miniatura no calendário, na lista e na tabela das Estatísticas | Capa de cada post (foto, primeira do carrossel, capa do Reel/vídeo) | | |
| 2 | Endereço da miniatura (inspecionar no navegador) | Do storage do CRM (R2), nunca do CDN da rede (ADR-006) | | |
| 3 | Mídia da sub-conta e `listar_midia` do conector | As capas importadas **não** aparecem | | |
| 4 | Post sem capa (ex.: texto do Facebook) | Entra sem miniatura, sem erro na importação | | |

## 5. Métricas da importação (HIS-03.1 a HIS-03.3)

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | Alcance, visualizações, curtidas, comentários, compartilhamentos e salvamentos de 3 posts por rede (Estatísticas × app/Studio, no mesmo dia) | Iguais (±5%); TikTok sem salvamentos; Facebook sem salvamentos | | |
| 2 | Coluna "Coleta" | "Na importação · <dia>" com a dica "Valor acumulado até o dia da importação; posts antigos não são atualizados." | | |
| 3 | Post com menos de 7 dias | Depois da importação, segue a escada normal (T+24h e T+7d aparecem nos dias seguintes) | | |
| 4 | Post com mais de 7 dias, um dia depois | O valor não muda (é o final) | | |
| 5 | ⚠ **Instagram, mídia anterior à conta profissional**: `GET /{ig-media-id}/insights?metric=reach,views,likes,comments,shares,saved` | Recusada com `#100` e `error_subcode` **2108006** (anotar código, subcódigo e mensagem). No CRM, o post entra com curtidas e comentários dos campos da lista e o resto vazio ("—"), sem derrubar a importação | | |
| 6 | Se o subcódigo do item 5 for outro | Parar: atualizar a seção 2 da spec 15 (e o Changelog), o tratamento em `instagram.insights.ts` e `history-media.json` | | |
| 7 | Estatísticas no período dos posts importados | Nota "Inclui posts publicados fora da plataforma (importados)"; origem "Publicado na rede" no filtro, nas colunas e no "Desempenho por"; KPIs = total da tabela = soma dos grupos (MET-07, CAT-05.3) | | |
| 8 | CSV e PDF mensal do mês com nativos | Coluna Origem com "Publicado na rede" (HIS-03.7) | | |

## 6. Histórico diário da conta (HIS-03.4, HIS-03.5)

| # | Conferência | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | "Dias de histórico" de cada conta | Instagram e Facebook até 90; TikTok 0 (a API não oferece); YouTube até 90 | | |
| 2 | Série diária das Estatísticas (90 dias) × Insights do app (Instagram e Facebook) | Alcance e visualizações de 3 dias batem (±5%; anotar o fuso do dia da Meta) | | |
| 3 | Dias que a coleta diária já tinha gravado antes da importação | Não foram sobrescritos (`collected_at` da coleta) | | |
| 4 | **Inscritos do YouTube**: total de hoje e de 3 dias passados × Studio (Analytics → Inscritos) | Total de cada dia = total atual − saldo (ganhos − perdas) dos dias seguintes; anotar a diferença | | |
| 5 | Seguidores do Instagram, Facebook e TikTok no passado | Nenhum valor antes da conexão (a série começa na conexão; decisão 4) | | |

## 7. Detecção diária (HIS-04)

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | No dia seguinte à importação, antes das 06:00 locais, publicar 1 post direto em cada rede | — | | |
| 2 | Depois da coleta diária das 06:00 (fuso da sub-conta) | O post novo aparece no calendário com o selo e "Na importação" (ou a escada, por ter menos de 7 dias), sem nova linha de importação em Contas | | |
| 3 | Publicar 1 post pelo CRM e esperar a coleta seguinte | Não é importado de novo (HIS-04.3) | | |
| 4 | Conta conectada sem importação concluída (cancelar a automática logo no início) | A detecção não roda nela (HIS-04.2) | | |

## 8. Cancelar, erros e reconectar

| # | Passo | Esperado | Resultado | Data |
| --- | --- | --- | --- | --- |
| 1 | "Importar histórico" (24 meses) e "Cancelar" logo depois | "Cancelada"; o que já tinha entrado fica; nenhuma página nova depois do cancelamento (HIS-01.6) | | |
| 2 | "Importar histórico" com outra importação da conta em andamento | Toast com "já está importando" (409 `HISTORY_IMPORT_RUNNING`) | | |
| 3 | Remover a permissão de insights no app e importar | "Concluída em parte" com o motivo de permissão em pt-BR (`PARTIAL`) | | |
| 4 | Revogar o acesso do app na rede no meio de uma importação | "Falhou" com o motivo de reconexão; a conta vai para "Reconectar" | | |
| 5 | Conta em "Reconectar" | "Importar histórico" desabilitado, com o motivo (HIS-01.1) | | |
| 6 | Desconectar uma conta e conectar de novo | Nova importação automática de 12 meses; os posts já importados são ignorados, não duplicam | | |
| 7 | "Importar todas" em Contas e "Importar histórico de todas as sub-contas" (OWNER) | Resumo de iniciadas e puladas; as que já importavam são puladas | | |
| 8 | Publicação agendada para o meio de uma importação grande | Sai no horário (atraso dentro do p99 de 60 s, O1) | | |

Se algum resultado divergir, parar e atualizar a seção 2 da spec 15 (e o Changelog), o adapter da rede em `apps/server/src/integrations/social/insights/` e a resposta montada em `apps/server/test/fixtures/social/<rede>/history*.json`, trocando-a pela resposta real sem tokens, ids nem legendas de clientes.

## Conta real (depois do deploy)

Primeira importação real: Vila Gastro (Instagram `vilagastromedicinadigestiva`, 20 posts no perfil em 22/12/2026). Conferir só as seções 2 (contagem), 3 (itens 1, 3 e 5), 5 (itens 1, 2 e 7) e 6 (item 2), sem "Remover do CRM" nem cancelar. Anotar aqui a data, as contagens e o tempo.

| Data | Posts no perfil | Encontrados | Importados | Ignorados | Dias | Tempo | Observações |
| --- | --- | --- | --- | --- | --- | --- | --- |
| | | | | | | | |
