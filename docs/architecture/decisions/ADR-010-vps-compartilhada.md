# ADR-010 — VPS compartilhada com o SisteminhaFinanceiro e proxy de borda único

**Status:** Aceito · 30/11/2026 · Altera o ADR-007 (VPS dedicada → VPS compartilhada)

## Contexto
O crmsociais vai rodar na mesma VPS Hostinger do SisteminhaFinanceiro. Hoje o Compose do Financeiro publica as portas 80/443 direto no container `web` (Caddy). Dois Compose não podem publicar as mesmas portas, e um único IP precisa atender os dois subdomínios com HTTPS.

## Decisão
- **Proxy de borda único:** um Caddy próprio (`/opt/edge`, Compose separado) é o único a publicar 80/443 e roteia por subdomínio. Ele participa de uma rede Docker externa `edge`.
- Cada aplicação conecta só o serviço que recebe tráfego (`web`/`api`) à rede `edge` e deixa de publicar portas. Banco, Redis e workers continuam em redes internas de cada projeto.
- **Bancos e Redis separados por projeto** (containers próprios): backup, upgrade e restauração independentes, e nenhuma chance de uma aplicação enxergar dados da outra. O Postgres e o Redis do crmsociais recebem limites de memória adequados ao tamanho real da VPS.
- Antes do deploy: conferir o plano da VPS (CPU, RAM, disco) e o uso atual do Financeiro; se a folga for pequena, subir de plano em vez de apertar os limites.
- A mudança no Compose do Financeiro (tirar `ports` do `web` e entrar na rede `edge`) é feita **na tarefa de produção da spec 00, com aviso prévio**, numa janela combinada, porque derruba o Financeiro por alguns segundos.

## Consequências
- O transcode de vídeo (worker do crmsociais) disputa CPU com o Financeiro: o `worker` tem limite de CPU e a fila de mídia, concorrência baixa.
- Um problema no Caddy de borda afeta as duas aplicações: a configuração fica versionada (no repositório do crmsociais, em `infra/edge/`) e é validada com `caddy validate` antes de recarregar.
- Os backups dos dois projetos vão para destinos separados.
