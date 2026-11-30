-- Base de permissões do ADR-002. Os roles são criados fora daqui (infra/postgres/init-roles.sh
-- em dev e nos testes; provisionamento em produção, tarefa 23). Esta migration roda como crm_owner.

-- Tabelas criadas por outro role ficariam sem os grants padrão abaixo (e com outro dono):
-- melhor falhar logo do que deixar o RLS e as permissões num estado inesperado.
DO $$
BEGIN
  IF current_user <> 'crm_owner' THEN
    RAISE EXCEPTION 'As migrations precisam rodar como crm_owner (DATABASE_MIGRATE_URL); usuário atual: %', current_user;
  END IF;
END
$$;

-- users.email é citext (e-mail único sem diferenciar maiúsculas). Extensão "trusted": o dono do banco instala.
CREATE EXTENSION IF NOT EXISTS citext;

-- Ninguém além do dono cria objetos no schema (FND-08.5).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Toda tabela que o crm_owner criar daqui em diante:
--   crm_app    lê e escreve (sujeito ao RLS), sem DDL
--   crm_system só lê (scheduler e health; BYPASSRLS)
ALTER DEFAULT PRIVILEGES FOR ROLE crm_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO crm_system;
