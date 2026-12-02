# Imagens de produção (FND-14.1). Alvos:
#   server - api, worker e scheduler (mesma imagem; o comando escolhe o processo, ADR-005)
#   tools  - migrations (crm_owner) e seed; só roda sob demanda, nunca como serviço
#   web    - SPA estática servida por um Caddy interno, porta 80, sem TLS (o TLS é do edge, ADR-010)
# Build: docker build --target server -t crmsociais-server .

ARG NODE_VERSION=24
ARG CADDY_VERSION=2.10

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm CI=true
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# ---- build: instala tudo, compila shared, server e web ----
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
ARG VITE_SENTRY_DSN=
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
RUN pnpm build
# `deploy` já leva dist/ e src/generated/ (o postinstall gera o cliente do Prisma).
# Runtime do server: só dependências de produção, dist e package.json.
RUN pnpm --filter @crmsociais/server deploy --prod --legacy /out/server  && cd /out/server && rm -rf src test prisma prisma.config.ts tsconfig*.json vitest*.ts
# Para migrations e seed: o mesmo, com as dependências de desenvolvimento (prisma, tsx).
RUN pnpm --filter @crmsociais/server deploy --legacy /out/tools

# ---- server ----
FROM node:${NODE_VERSION}-bookworm-slim AS server
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/server ./
USER node
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/main.api.js"]

# ---- tools ----
FROM node:${NODE_VERSION}-bookworm-slim AS tools
ENV NODE_ENV=production PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# O tsconfig do server estende ../../tsconfig.base.json (o seed roda com tsx).
WORKDIR /app/apps/server
COPY --from=build /app/tsconfig.base.json /app/tsconfig.base.json
COPY --from=build --chown=node:node /out/tools ./
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ---- web ----
FROM caddy:${CADDY_VERSION}-alpine AS web
COPY infra/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
EXPOSE 80
