# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Equipe da agência Mais Pacientes, no horário comercial: dono e coordenação (gerenciam sub-contas e usuários), social media (agenda, publica, aprova), redator e designer (rascunhos e mídia) e analista (leitura). Alternam entre muitos clientes no mesmo dia. O cliente (médico ou clínica) não tem login; no futuro aprova posts por link público.

## Product Purpose

Agendar posts e acompanhar estatísticas das redes sociais dos clientes. Cada cliente é uma sub-conta isolada. Sucesso: posts publicados no horário e sem duplicidade, números consistentes e muitos clientes operados com segurança.

## Operating Context

Troca constante de sub-conta; listas, biblioteca de mídia e, nas próximas specs, calendário, prévias de posts e gráficos. Referência de mercado: Social Planner do CRM Macro.

## Capabilities and Constraints

- Interface em pt-BR; escopo e itens fora de escopo em `docs/product/visao.md`.
- Stack em `docs/architecture/stack.md`. Papéis e permissões em `packages/shared/src/permissions.ts`.
- Um único tema, claro, nesta fase.

## Brand Commitments

- Nome exibido: Mais Pacientes.
- Não há identidade visual anterior a seguir: ela é criada neste produto.

## Evidence on Hand

Sem logo, cores, fontes ou materiais de marca no repositório. Não inventar depoimentos, números de clientes ou resultados.

## Product Principles

1. Sempre deixar claro em qual cliente se está trabalhando.
2. Estado visível: o que foi publicado, o que falhou e quando os dados foram atualizados.
3. Controles familiares antes de invenção.

## Accessibility & Inclusion

Contraste AA, navegação por teclado, rótulos acessíveis em pt-BR e uso a partir de 375 px de largura.
