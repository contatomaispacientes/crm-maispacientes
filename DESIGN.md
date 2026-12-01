---
name: Mais Pacientes
description: Mesa de operação da agência, em que o cliente aberto nunca é ambíguo.
colors:
  background: "oklch(0.985 0.004 265)"
  foreground: "oklch(0.22 0.02 265)"
  card: "oklch(1 0 0)"
  primary: "oklch(0.5 0.2 265)"
  primary-hover: "oklch(0.45 0.2 265)"
  primary-foreground: "oklch(0.99 0.003 265)"
  secondary: "oklch(0.955 0.008 265)"
  muted: "oklch(0.96 0.006 265)"
  muted-foreground: "oklch(0.47 0.02 265)"
  accent: "oklch(0.95 0.014 265)"
  destructive: "oklch(0.53 0.2 25)"
  border: "oklch(0.91 0.008 265)"
  input: "oklch(0.66 0.02 265)"
  sidebar: "oklch(0.24 0.03 265)"
  sidebar-foreground: "oklch(0.94 0.008 265)"
  sidebar-muted: "oklch(0.74 0.02 265)"
  sidebar-hover: "oklch(0.3 0.035 265)"
  sidebar-active: "oklch(0.34 0.06 265)"
  sidebar-active-foreground: "#ffffff"
  sidebar-highlight: "oklch(0.78 0.12 265)"
  sidebar-border: "oklch(0.33 0.03 265)"
  location-ink: "oklch(0.2 0.03 265)"
  location-coral: "oklch(0.72 0.13 25)"
  location-ocre: "oklch(0.72 0.12 70)"
  location-oliva: "oklch(0.72 0.12 115)"
  location-verde: "oklch(0.72 0.13 150)"
  location-turquesa: "oklch(0.72 0.11 195)"
  location-celeste: "oklch(0.72 0.11 235)"
  location-orquidea: "oklch(0.72 0.13 320)"
  location-rosa: "oklch(0.72 0.13 355)"
typography:
  headline:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.333
    letterSpacing: "-0.025em"
    fontFeature: "'cv11'"
  headline-compact:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.025em"
    fontFeature: "'cv11'"
  title:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: "-0.015em"
    fontFeature: "'cv11'"
  client-name:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: "1.25rem"
    fontFeature: "'cv11'"
  body:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "'cv11'"
  control:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    fontFeature: "'cv11'"
  label:
    fontFamily: "Inter Variable, ui-sans-serif, system-ui, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    fontFeature: "'cv11'"
rounded:
  md: "6px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  item: "10px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 16px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-outline:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 12px"
    height: "32px"
  button-outline-hover:
    backgroundColor: "{colors.accent}"
  input:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "4px 12px"
    height: "36px"
  nav-item:
    textColor: "{colors.sidebar-foreground}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    padding: "0 10px"
    height: "36px"
  nav-item-hover:
    backgroundColor: "{colors.sidebar-hover}"
  nav-item-active:
    backgroundColor: "{colors.sidebar-active}"
    textColor: "{colors.sidebar-active-foreground}"
  location-chip:
    textColor: "{colors.location-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    size: "32px"
  location-chip-sm:
    textColor: "{colors.location-ink}"
    rounded: "{rounded.md}"
    size: "24px"
  list-option-selected:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.foreground}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px"
  content-surface:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.md}"
  state-icon:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.full}"
    size: "48px"
---

# Design System: Mais Pacientes

## Overview

**Creative North Star: "Mesa de operação"**

A interface é uma mesa de operação para quem troca de cliente muitas vezes no mesmo dia. Um trilho lateral escuro, em tinta azulada, guarda a identidade do cliente aberto e a navegação. O conteúdo fica ao lado, em um quase branco frio, com superfícies planas. A pergunta que a tela responde primeiro é "em qual cliente estou?": o seletor no topo do trilho mostra um chip com as iniciais da sub-conta sobre a cor dela, com o nome ao lado.

A densidade é de ferramenta de trabalho: texto base de 14 px, uma família só (Inter Variable), três pesos e um raio de 6 px. A cor tem função. O ultramar indica ação primária, foco e item ativo, e as oito cores de sub-conta identificam o cliente. Os controles são os familiares (shadcn/ui com ícones lucide). Há um único tema, claro, com contraste AA e uso a partir de 375 px. A direção recusa a sidebar branca genérica de SaaS, em que a sub-conta é só um texto num dropdown.

**Estado desta versão:** o sistema foi extraído da casca (trilho, barra móvel, seletor de sub-conta, cabeçalho de página e estados) e das telas de autenticação e conta. As telas da agência e da sub-conta ainda são provisórias ("Em construção"). Tabelas, calendário, prévias de posts e gráficos não existem no build e não têm regra aqui.

**Key Characteristics:**
- Trilho em tinta e conteúdo claro e frio.
- Sub-conta identificada por chip de iniciais, cor estável e nome.
- Ultramar reservado a ação, foco, item ativo e seleção.
- Superfícies planas; sombra no que flutua.
- Uma família, base de 14 px, raio de 6 px.

## Colors

Neutros frios puxados para o matiz 265, um acento ultramar no mesmo matiz e um conjunto separado de oito cores para identificar clientes. Os valores são OKLCH, como em `apps/web/src/index.css`; as cores de sub-conta vêm de `apps/web/src/lib/location-color.ts`.

### Primary
- **Ultramar de comando** (`primary`, com `primary-hover`): botão primário, anel de foco, cursor de texto, marca de "Atual" no seletor e ações em formato de link. A seleção de texto usa o mesmo matiz, mais claro.
- **Ultramar do trilho** (`sidebar-highlight`): versão clara do acento sobre a tinta, no ícone do item ativo e no contorno de foco dentro do trilho e da barra móvel.

### Tertiary
- **Cores de sub-conta** (`location-coral`, `location-ocre`, `location-oliva`, `location-verde`, `location-turquesa`, `location-celeste`, `location-orquidea`, `location-rosa`): fundo do chip da sub-conta. Todas têm L 0.72, e as iniciais em **Tinta do chip** (`location-ink`) ficam entre 6,8:1 e 7,7:1. A cor é derivada do id (hash FNV-1a), sem coluna no banco, e é a mesma em qualquer computador. Com oito tons, clientes diferentes repetem cor.

### Neutral
- **Quase branco frio** (`background`): fundo do conteúdo.
- **Branco** (`card`): superfícies de conteúdo, campos, botão de contorno, popover e menu.
- **Texto tinta** (`foreground`): texto principal.
- **Texto de apoio** (`muted-foreground`): descrições, placeholders, ícones de menu e mensagens de carregamento.
- **Névoas** (`secondary`, `muted`, `accent`): fundo do ícone de estado, blocos de esqueleto e hover ou opção destacada, nessa ordem.
- **Divisória** (`border`): bordas de superfícies e separadores.
- **Contorno de campo** (`input`): borda de campo, com 3,1:1 sobre o branco. No botão de contorno entra a 50% de opacidade.
- **Tinta do trilho** (`sidebar`): fundo do trilho, da gaveta e da barra móvel, com `sidebar-foreground` no texto, `sidebar-muted` em rótulos e ícones inativos (7,1:1), `sidebar-hover`, `sidebar-active` e `sidebar-border`.

### Estado
- **Vermelho de falha** (`destructive`): variante destrutiva do botão, borda de campo inválido e ícone do estado de erro.

O CSS também declara pares de sucesso e atenção (`--success`, `--success-soft`, `--warning`, `--warning-soft`). Nenhum componente os usa ainda, por isso ficam fora dos tokens até a primeira tela que os aplique.

### Named Rules
**Regra do Ultramar com Função.** O acento marca ação primária, foco, item ativo e seleção. Ele não é fundo decorativo nem cor de área grande.

**Regra do Matiz Reservado.** Nenhuma cor de sub-conta usa o matiz 265, que pertence ao acento. Uma cor nova de sub-conta mantém L 0.72 e passa de 6:1 com `location-ink`.

**Regra do Nome ao Lado.** A cor nunca identifica um cliente sozinha. O chip leva as iniciais e o nome aparece sempre junto.

## Typography

**Display Font:** não há fonte de display.
**Body Font:** Inter Variable, empacotada via `@fontsource-variable/inter` (com ui-sans-serif, system-ui, Segoe UI e sans-serif de reserva).

**Character:** uma sans só, compacta e legível, com a variante `cv11` ligada em todo o corpo. A hierarquia vem de tamanho e peso (400, 500 e 600), em caixa normal de frase.

### Hierarchy
- **Headline** (600, 1.5rem a partir de 768 px; `headline-compact`, 1.25rem, abaixo disso): título da página, um por tela, com tracking de -0.025em. O título das telas públicas provisórias usa o tamanho compacto em qualquer largura.
- **Title** (600, 1rem): título dos estados vazio, de erro e de página não encontrada.
- **Client name** (600, 0.9375rem, entrelinha de 1.25rem): nome da sub-conta no seletor, em uma linha com reticências.
- **Body** (400, 0.875rem, 1.5): texto base. Mensagens de estado têm largura máxima de 24rem (`max-w-sm`).
- **Control** (500, 0.875rem): botões, itens do trilho e nome do usuário.
- **Label** (500, 0.75rem): nomes dos grupos do trilho ("Sub-conta", "Agência") e iniciais do chip médio, estas em 600. Textos de apoio em 0.75rem, como o papel do usuário, usam peso 400.

### Named Rules
**Regra dos Números em Coluna.** `table`, `time` e a classe `.tabular` usam algarismos tabulares. Todo número que se compara na vertical entra por um desses três.

Títulos `h1` a `h3` usam `text-wrap: balance`.

## Layout

A casca é uma grade de duas colunas a partir de 768 px: trilho fixo de 15.5rem (248 px) e conteúdo fluido (`minmax(0, 1fr)`). O trilho ocupa a altura da janela (`100dvh`), fica preso no topo e tem três zonas: seletor de sub-conta, navegação com rolagem própria e usuário no rodapé, separadas por linhas de `sidebar-border`.

Abaixo de 768 px o trilho some. Uma barra superior fixa de 56 px mostra o botão de menu (alvo de 40 px) e o cliente atual (chip pequeno e nome). O menu abre o mesmo trilho em uma gaveta à esquerda, com largura `min(18rem, 85vw)`.

O conteúdo fica centralizado com largura máxima de 72rem (1152 px) e respiro de 16 por 24 px no telefone e 32 px no desktop. O cabeçalho de página põe título e descrição à esquerda e ações à direita, alinhados pela base, quebra linha quando falta espaço e deixa 24 px até o conteúdo.

O ritmo segue a escala de 4 px do Tailwind. No trilho: 2 px entre itens, 24 px entre grupos, 12 px de margem lateral e 10 px de recuo interno. Um link "Pular para o conteúdo" aparece ao receber foco.

## Elevation & Depth

A profundidade vem de tom: tinta escura no trilho, quase branco no fundo e branco nas superfícies, que são planas e delimitadas por borda de 1 px. Sombra aparece nas camadas que flutuam sobre a tela e, quase imperceptível, no botão primário. Os valores estão no código como utilitários; não há tokens de sombra no CSS.

### Shadow Vocabulary
- **Botão primário** (`box-shadow: 0 1px 2px oklch(0.3 0.1 265 / 0.25)`): apenas na variante primária.
- **Flutuante** (`box-shadow: 0 6px 24px oklch(0.2 0.03 265 / 0.18)`): popover, menu suspenso e toast, sempre com borda.
- **Gaveta** (`box-shadow: 0 8px 32px oklch(0.15 0.03 265 / 0.35)`): gaveta móvel, sobre um véu de `oklch(0.15 0.02 265 / 0.5)`.

O movimento é curto e explica mudança de estado: cores em 150 ms com ease-out, popover com fade e escala a partir de 98%, menu com fade, gaveta deslizando em 300 ms na entrada e 200 ms na saída, e pulso nos esqueletos. Com `prefers-reduced-motion`, animações e transições caem para 0,01 ms.

### Named Rules
**Regra do Plano em Repouso.** Superfície de conteúdo não tem sombra. Sombra grande significa que a camada flutua e pode ser fechada.

## Shapes

Um raio só: 6 px (`--radius`, 0.375rem) em botões, campos, itens, chips, superfícies, popovers e menus. No código, `rounded-md` e `rounded-lg` resolvem para o mesmo valor. O círculo completo fica para o avatar do usuário e o fundo do ícone dos estados. A gaveta encosta nas bordas da tela, com cantos retos.

Bordas têm 1 px. A borda tracejada tem um uso: o espaço do chip quando nenhuma sub-conta está aberta ou a sub-conta está indisponível.

A barra de rolagem é fina, com polegar em `oklch(0.8 0.015 265)` e trilha transparente.

## Components

Controles familiares, compactos e discretos, com base em shadcn/ui (estilo new-york) e ícones lucide, em geral com 16 px.

### Buttons
- **Shape:** 6 px; altura de 36 px por padrão, 32 px no pequeno, 40 px no grande e 36 por 36 px no de ícone.
- **Primary:** ultramar com texto quase branco e sombra mínima; no hover vai para `primary-hover`.
- **Outline:** fundo branco e borda de `input` a 50%; hover em `accent`. É a variante visível nas telas atuais ("Tentar de novo", "Ir para o início").
- **Secondary / Ghost / Link / Destructive:** definidas no primitivo (névoa, sem fundo, texto ultramar com sublinhado no hover e vermelho a 90% no hover).
- **Focus / Disabled:** anel de 3 px do ultramar a 40%; desativado a 50% de opacidade, sem cliques.

### Chip de sub-conta (assinatura)
- Quadrado com raio de 6 px, fundo na cor da sub-conta e iniciais em `location-ink`, peso 600, algarismos tabulares. Médio de 32 px (texto de 12 px) no seletor; pequeno de 24 px (texto de 11 px) na lista do seletor e na barra móvel.
- As iniciais são as da primeira e da última palavra do nome, sem títulos nem preposições, para "Clínica Exemplo A" virar CA e "Clínica Exemplo B" virar CB.
- É decorativo para leitores de tela (`aria-hidden`); o nome vem ao lado.
- A direção original previa um ponto de cor. O chip com iniciais o substituiu, adaptação aceita na revisão.

### Seletor de sub-conta (assinatura)
- Botão de largura total no topo do trilho: chip, o rótulo de campo "Sub-conta" (11 px, `sidebar-muted`, dentro do próprio controle), o nome em `client-name` e o ícone de abrir. Hover e aberto usam `sidebar-hover`.
- **Estados:** carregando (chip pulsando, "Carregando…"), erro ("Sub-conta indisponível") e nenhuma escolhida ("Escolher…"), os dois últimos com chip tracejado. Uma sub-conta carregando nunca aparece como "nenhuma".
- **Lista:** popover de até 20rem com campo de busca de 40 px e lista de até 18rem. Cada opção tem chip pequeno e nome; a destacada ganha `accent` e a atual, um check ultramar. Enquanto os resultados não correspondem à busca digitada, nada antigo pode ser selecionado.
- Trocar de sub-conta mantém a seção atual.

### Cards / Containers
- **Corner Style:** 6 px.
- **Background:** branco sobre o quase branco.
- **Shadow Strategy:** nenhuma (ver Elevation & Depth).
- **Border:** 1 px de `border`.
- **Internal Padding:** definido pelo conteúdo. O único uso atual envolve um estado, com 24 px laterais e 56 px verticais.

### Inputs / Fields
Nas telas de autenticação, o campo tem 40 px, rótulo acima e dica e erro ligados por `aria-describedby`. Erros do envio aparecem acima dos campos, em caixa com borda vermelha e ícone. Telas sem menu usam a faixa em tinta só com o nome do produto e o formulário centralizado, em superfície branca a partir de 640 px.
- **Style:** 36 px de altura, fundo branco, borda de `input`, raio de 6 px, recuo lateral de 12 px.
- **Focus:** borda em ultramar e anel de 3 px a 30%.
- **Error / Disabled:** `aria-invalid` troca a borda para vermelho; o anel de foco fica em vermelho a 20%. Desativado a 50%.

### Navigation
- Dois grupos com título, "Sub-conta" e "Agência". Os itens obedecem às permissões do usuário.
- Item de 36 px com ícone e texto em `control`. Em repouso, texto a 85% e ícone em `sidebar-muted`; no hover, `sidebar-hover` e texto pleno; ativo, `sidebar-active`, texto branco e ícone em `sidebar-highlight`.
- No rodapé, o usuário com avatar circular genérico, nome e papel, abrindo um menu para cima na largura do gatilho.
- Dentro do trilho e da barra móvel, o contorno de foco usa `sidebar-highlight`. Fora deles, o padrão é um contorno ultramar de 2 px com afastamento de 2 px.

### Menus, popovers e toasts
Fundo branco, borda, 6 px de raio, sombra flutuante e afastamento de 6 px do gatilho. Toasts entram no canto superior direito, com botão de fechar.

### Estados de lista
- **Vazio:** centralizado, ícone de 24 px em círculo de 48 px com névoa, título, uma frase que diz o que fazer e, quando houver, uma ação.
- **Carregando:** linhas com o formato da lista (quadrado de 32 px e duas barras), separadas por divisórias.
- **Erro:** mesma composição do vazio, com ícone vermelho sobre vermelho muito claro, título "Não deu para carregar" e "Tentar de novo" em botão de contorno pequeno.
- **Não encontrado:** a mesma tela para rota inexistente e para falta de acesso.

## Do's and Don'ts

Guardas tiradas do build e da direção aprovada.

### Do:
- **Faça** o cliente atual aparecer com chip e nome no trilho (desktop) e na barra superior (abaixo de 768 px).
- **Faça** toda representação de sub-conta usar o mesmo chip, com cor derivada do id e o nome ao lado.
- **Faça** a ação primária ficar à direita do título da página, em ultramar.
- **Faça** toda lista ter os estados vazio, carregando e erro, com a composição descrita acima.
- **Faça** o raio ser de 6 px; círculo completo só no avatar e no ícone de estado.
- **Faça** o texto da interface em pt-BR, em caixa normal de frase, com contraste AA e foco visível.

### Don't:
- **Não** troque o trilho em tinta por uma sidebar branca genérica, nem reduza a sub-conta a um texto num dropdown.
- **Não** use o matiz 265 como cor de sub-conta.
- **Não** identifique um cliente apenas pela cor.
- **Não** dê sombra a superfícies de conteúdo em repouso.
- **Não** apresente um cliente em carregamento ou com erro como se nenhum estivesse aberto.
- **Não** transforme o rótulo de campo do seletor em sobretítulo acima de títulos de página ou de seção.
