#!/bin/sh
# Cria os três roles do ADR-002 na primeira inicialização do volume do Postgres.
#   crm_owner  - dono do banco e do schema; usado só pelas migrations
#   crm_app    - api e worker; sujeito ao RLS (NOBYPASSRLS), sem DDL
#   crm_system - scheduler; BYPASSRLS, só leitura (grants na migration 0000)
# Grants por tabela e o REVOKE CREATE ficam na migration 0000_roles_and_rls (tarefa 5).
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v dbname="$POSTGRES_DB" \
  -v owner_pw="$CRM_OWNER_PASSWORD" \
  -v app_pw="$CRM_APP_PASSWORD" \
  -v system_pw="$CRM_SYSTEM_PASSWORD" <<'SQL'
CREATE ROLE crm_owner LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD :'owner_pw';
CREATE ROLE crm_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'app_pw';
CREATE ROLE crm_system LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD :'system_pw';

ALTER DATABASE :"dbname" OWNER TO crm_owner;
REVOKE ALL ON DATABASE :"dbname" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"dbname" TO crm_app, crm_system;

ALTER SCHEMA public OWNER TO crm_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO crm_app, crm_system;
SQL
