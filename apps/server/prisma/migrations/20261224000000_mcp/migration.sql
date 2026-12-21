-- Conector MCP (spec 14): enum, quatro tabelas (uma da classe Agência e três da classe Sistema),
-- índices, CHECKs, RLS e permissões. Roda como crm_owner. Só cria tipos, tabelas e índices novos
-- (inclusive o único (id, agency_id) em users, alvo da FK composta): nada destrutivo.

-- CreateEnum
CREATE TYPE "mcp_token_kind" AS ENUM ('ACCESS', 'REFRESH');

-- CreateTable
CREATE TABLE "mcp_clients" (
    "id" UUID NOT NULL,
    "client_id" TEXT NOT NULL,
    "client_name" TEXT NOT NULL,
    "redirect_uris" TEXT[],
    "token_endpoint_auth_method" TEXT NOT NULL,
    "client_secret_hash" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ,

    CONSTRAINT "mcp_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_authorizations" (
    "id" UUID NOT NULL,
    "agency_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['crm']::TEXT[],
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "mcp_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_auth_codes" (
    "code_hash" TEXT NOT NULL,
    "authorization_id" UUID NOT NULL,
    "agency_id" UUID NOT NULL,
    "code_challenge" TEXT NOT NULL,
    "redirect_uri" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_auth_codes_pkey" PRIMARY KEY ("code_hash")
);

-- CreateTable
CREATE TABLE "mcp_tokens" (
    "token_hash" TEXT NOT NULL,
    "authorization_id" UUID NOT NULL,
    "agency_id" UUID NOT NULL,
    "kind" "mcp_token_kind" NOT NULL,
    "family_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "used_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_tokens_pkey" PRIMARY KEY ("token_hash")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_clients_client_id_key" ON "mcp_clients"("client_id");

-- CreateIndex
CREATE INDEX "mcp_clients_created_at_idx" ON "mcp_clients"("created_at");

-- CreateIndex
CREATE INDEX "mcp_authorizations_user_id_created_at_idx" ON "mcp_authorizations"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "mcp_authorizations_agency_id_created_at_idx" ON "mcp_authorizations"("agency_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "mcp_authorizations_client_id_idx" ON "mcp_authorizations"("client_id");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_authorizations_id_agency_id_key" ON "mcp_authorizations"("id", "agency_id");

-- CreateIndex
CREATE INDEX "mcp_auth_codes_authorization_id_idx" ON "mcp_auth_codes"("authorization_id");

-- CreateIndex
CREATE INDEX "mcp_auth_codes_expires_at_idx" ON "mcp_auth_codes"("expires_at");

-- CreateIndex
CREATE INDEX "mcp_tokens_authorization_id_idx" ON "mcp_tokens"("authorization_id");

-- CreateIndex
CREATE INDEX "mcp_tokens_family_id_idx" ON "mcp_tokens"("family_id");

-- CreateIndex
CREATE INDEX "mcp_tokens_expires_at_idx" ON "mcp_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "users_id_agency_id_key" ON "users"("id", "agency_id");

-- AddForeignKey
ALTER TABLE "mcp_authorizations" ADD CONSTRAINT "mcp_authorizations_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_authorizations" ADD CONSTRAINT "mcp_authorizations_user_id_agency_id_fkey" FOREIGN KEY ("user_id", "agency_id") REFERENCES "users"("id", "agency_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_authorizations" ADD CONSTRAINT "mcp_authorizations_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "mcp_clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_authorization_id_agency_id_fkey" FOREIGN KEY ("authorization_id", "agency_id") REFERENCES "mcp_authorizations"("id", "agency_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_authorization_id_agency_id_fkey" FOREIGN KEY ("authorization_id", "agency_id") REFERENCES "mcp_authorizations"("id", "agency_id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ───────── Além do que o Prisma expressa ─────────

-- Cliente: nome de 1 a 100, de 1 a 5 endereços de retorno, método de autenticação conhecido e o
-- segredo só (e sempre) em client_secret_post. A lista permitida é conferida no service (shared).
ALTER TABLE "mcp_clients" ADD CONSTRAINT "mcp_clients_client_name_check"
  CHECK (char_length("client_name") BETWEEN 1 AND 100);
ALTER TABLE "mcp_clients" ADD CONSTRAINT "mcp_clients_redirect_uris_check"
  CHECK ("redirect_uris" IS NOT NULL AND cardinality("redirect_uris") BETWEEN 1 AND 5
         AND array_ndims("redirect_uris") = 1 AND array_position("redirect_uris", NULL) IS NULL);
ALTER TABLE "mcp_clients" ADD CONSTRAINT "mcp_clients_token_endpoint_auth_method_check"
  CHECK ("token_endpoint_auth_method" IN ('none', 'client_secret_post'));
ALTER TABLE "mcp_clients" ADD CONSTRAINT "mcp_clients_client_secret_check"
  CHECK (("token_endpoint_auth_method" = 'client_secret_post') = ("client_secret_hash" IS NOT NULL));

-- Autorização: só o escopo crm, ao menos um, lista nunca nula.
ALTER TABLE "mcp_authorizations" ADD CONSTRAINT "mcp_authorizations_scopes_check"
  CHECK ("scopes" IS NOT NULL AND cardinality("scopes") >= 1 AND "scopes" <@ ARRAY['crm']::text[]);

-- Código: desafio PKCE S256 (base64url de 43 caracteres) e validade depois da criação.
ALTER TABLE "mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_code_challenge_check"
  CHECK ("code_challenge" ~ '^[A-Za-z0-9_-]{43}$');
ALTER TABLE "mcp_auth_codes" ADD CONSTRAINT "mcp_auth_codes_expires_at_check"
  CHECK ("expires_at" > "created_at");

-- Token: validade depois da criação; "usado" só existe na renovação (rotação, MCP-01.5).
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_expires_at_check"
  CHECK ("expires_at" > "created_at");
ALTER TABLE "mcp_tokens" ADD CONSTRAINT "mcp_tokens_used_at_check"
  CHECK ("used_at" IS NULL OR "kind" = 'REFRESH');

-- ───────── Row-Level Security (ADR-002, MCP-05.1) ─────────
-- Classe Agência: a política filtra a agência; quem lista as conexões é OWNER ou ADMIN (service).
-- mcp_clients, mcp_auth_codes e mcp_tokens são classe Sistema, como refresh_tokens, acessadas só
-- pelo módulo mcp-auth: o registro vem antes de haver agência, e o código e o token são achados
-- pelo HMAC antes de saber a agência. O agency_id desnormalizado nos dois últimos (FK composta com
-- a autorização) é o que deixa o guard entrar no contexto da agência para ler a autorização com RLS.

ALTER TABLE "mcp_authorizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mcp_authorizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY agency_isolation ON "mcp_authorizations"
  USING ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid)
  WITH CHECK ("agency_id" = nullif(current_setting('app.agency_id', true), '')::uuid);

-- ───────── Permissões ─────────
-- crm_app recebe DML pelos privilégios padrão. O crm_system não lê nada das quatro: a limpeza
-- diária roda no worker (seção 3.5 da spec).
REVOKE ALL ON "mcp_clients", "mcp_authorizations", "mcp_auth_codes", "mcp_tokens" FROM crm_system;
