#!/bin/sh
# Première initialisation du volume Postgres uniquement : base et rôle dédiés à Keycloak.
# Le mot de passe passe par une variable psql et la journalisation des instructions est coupée
# pour cette transaction : il n'apparaît pas dans les journaux du serveur.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v keycloak_password="$KEYCLOAK_DB_PASSWORD" <<'EOSQL'
begin;
set local log_statement = 'none';
set local log_min_error_statement = 'panic';
create role keycloak login password :'keycloak_password';
commit;
create database keycloak owner keycloak;
revoke all on database keycloak from public;
EOSQL
