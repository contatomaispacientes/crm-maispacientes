# Plano — entrega mínima funcional

> 17/12/2026 · Objetivo: a equipe da Mais Pacientes usar o crmsociais de verdade com 1 ou 2 clientes. Sem specs novas até lá.

## Onde estamos

- **Código:** specs 00 a 13 implementadas e testadas com mocks: agendamento, calendário, métricas, relatórios, aprovação, notificações, filas, categorias, metas.
- **Produção:** a VPS já roda o sistema em `crmsociais.maispacientes.ia.br`, com HTTPS, backup e monitoramento. Cada push no `main` com o CI verde faz deploy sozinho.
- **O que falta para usar de verdade:** nenhuma rede social está conectada em produção. Sem app nas redes, não dá para conectar contas, publicar nem coletar métricas.

## Recorte mínimo

- **Redes:** só **Instagram e Facebook**. TikTok e YouTube ficam para a segunda leva.
- **Quem conecta:** a própria equipe, com as Páginas e os Instagrams que ela já administra no Business Manager.
- **O que fica para a segunda leva:** o convite para o cliente conectar as contas sozinho, que depende do App Review.

**Atalho: modo de desenvolvimento da Meta.** Com o app nesse modo, quem tem papel no app (administrador, desenvolvedor ou testador) conecta e publica sem App Review. Dá para começar a usar enquanto a revisão corre.

## Passo a passo

### 1. Deixar a base estável (eu, 1 dia)
- [ ] CI sempre verde: hoje alguns testes antigos estouram o tempo quando a máquina está carregada, e o deploy só sai com o CI verde.
- [ ] Conferir na VPS que a versão da spec 13 subiu (migrations, `/health`, `/health/scheduler`).
- [ ] Conferir memória e disco da VPS com worker e scheduler rodando as varreduras novas.

### 2. Páginas públicas exigidas pela Meta (você + eu, 1 dia)
- [ ] Política de privacidade, com exclusão de dados e LGPD.
- [ ] Termos de uso.
- [ ] URL de exclusão de dados.

Eu escrevo e publico as três no próprio domínio; você revisa o texto.

### 3. App da Meta em modo de desenvolvimento (você, com o roteiro `docs/integrations/roteiro-app-meta.md`, meio dia)
- [ ] App do tipo Business no portfólio da agência.
- [ ] Login do Facebook para Empresas com as duas configurações do ADR-019.
- [ ] `redirect_uri` de produção cadastrados.
- [ ] Papel de testador ou desenvolvedor para cada pessoa da equipe que vai conectar contas.
- [ ] App ID, segredo e config IDs no `infra/app.env` da VPS. Eu faço essa parte com você e não registro os valores em lugar nenhum.

### 4. Validação de ponta a ponta com uma conta de teste (eu + você, 1 a 2 dias)

Roteiros já escritos em `docs/testes/`:
- [ ] `conexoes-sandbox.md`: conectar Página e Instagram (tarefa 18 da spec 01).
- [ ] `publicacao-sandbox.md`: publicar foto, carrossel e Reel; agendar e ver sair no horário.
- [ ] `composer-sandbox.md`: primeiro comentário (tarefa 19 da spec 03).
- [ ] `metricas-sandbox.md`: métricas aparecem até T+24h (tarefa 9 da spec 04).

Tudo que der diferente da API real vira correção, com teste, antes do piloto.

### 5. Piloto com 1 ou 2 clientes (equipe, 2 semanas)
- [ ] Criar as sub-contas e os usuários (convite por e-mail), com papéis.
- [ ] Conectar as contas reais dos clientes.
- [ ] Agendar uma semana de conteúdo pelo calendário; acompanhar publicações, falhas e métricas.
- [ ] Usar o link de aprovação com um cliente.
- [ ] Anotar o que atrapalha: vira lista de ajustes, não spec nova.

### 6. Em paralelo, sem bloquear o piloto (você)
- [ ] **Business Verification** da agência na Meta (CNPJ e documentos): costuma levar dias ou semanas.
- [ ] **App Review** com os escopos de publicação, insights e comentários. Precisa de screencasts do fluxo, que eu ajudo a roteirizar. Libera o convite ao cliente e tira o limite de "só quem tem papel no app".
- [ ] **TikTok** (audit) e **Google/YouTube** (verificação OAuth e cota): pedidos abertos agora, porque a espera é longa.

### 7. Depois do piloto
- [ ] Ajustes da lista do piloto.
- [ ] TikTok e YouTube na validação em sandbox (tarefa 7 da spec 10) e depois em produção.
- [ ] Só então voltar às specs novas (desempenho no calendário, recorrência avançada etc.).

## Riscos

- **Limites do modo de desenvolvimento:** cada pessoa da equipe precisa de papel no app, e o cliente não consegue conectar pelo convite.
- **A Meta muda nomes de métricas e regras sem aviso:** é para isso que serve o passo 4.
- **VPS de 1 vCPU dividida com o Financeiro:** acompanhar no Kuma durante o piloto.
