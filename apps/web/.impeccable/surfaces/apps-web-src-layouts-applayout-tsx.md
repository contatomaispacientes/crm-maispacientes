---
version: 1
slug: "apps-web-src-layouts-applayout-tsx"
primary_target: "apps/web/src/layouts/AppLayout.tsx"
related_targets: ["apps/web/src/components/location-switcher.tsx"]
---

Escopo: casca do app web (AppLayout, menu lateral, LocationSwitcher, estados), base de todas as telas autenticadas. Modo: Operate.

Público e tarefa: equipe da agência alternando entre muitos clientes no mesmo dia; a tarefa é achar a sub-conta certa e a seção certa sem errar de cliente.

Restrições: pt-BR, tema claro único, AA, utilizável a 375 px (gaveta < 768 px), controles shadcn.

## Direction contract

THESIS: uma mesa de operação, em que o cliente atual nunca é ambíguo. Recusa a sidebar branca genérica de SaaS, em que a sub-conta é só um texto num dropdown.

OWN-WORLD: trilho lateral em tinta (oklch 0.24 0.03 265) com texto claro; conteúdo em quase branco frio (0.985 0.004 265); acento ultramar (0.50 0.20 265) só para ação primária, foco e item ativo; cada sub-conta tem uma cor própria entre 8 tons AA, derivada do id, mostrada como um ponto no seletor, no topo e nas listas. Inter Variable com algarismos tabulares, base de 14 px, raio de 6 px.

STORY: quem entra vê no topo do trilho qual cliente está aberto, troca pelo seletor com busca sem perder a seção e acha as áreas da agência abaixo, separadas.

FIRST VIEWPORT: trilho de 248 px à esquerda: seletor do cliente no topo (ponto de cor, nome em 15 px semibold), grupos "Sub-conta" e "Agência", usuário no rodapé. Conteúdo: título da página à esquerda e ação primária à direita, lista logo abaixo. Abaixo de 768 px, uma barra superior com o cliente atual e o botão do menu, que abre o trilho numa gaveta.

FORM: proposta direta aprovada pelo usuário em 01/12/2026, sem rodada de alternativas (escolha dele). Sem seed key.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
