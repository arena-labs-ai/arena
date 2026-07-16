#!/bin/sh
set -e

# Runs once on initdb (when the postgres-data volume is empty). Keycloak needs
# its own database alongside the application database.
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE DATABASE keycloak;
EOSQL
