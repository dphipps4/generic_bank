#!/bin/sh
# Puts AegisForge's tables into a database of their own, aegis, in Generic Bank's Postgres, gives
# its two logins their passwords, and asks for a tuning run, so that the lessons in settings/ as
# they are now get proved and installed. Every statement can be run again.
set -eu
secrets=/run/aegisforge
export PGHOST=postgres PGUSER=postgres PGPASSWORD="$POSTGRES_PASSWORD" PGOPTIONS="--client-min-messages=warning"
psql -tAc "select 1 from pg_database where datname = 'aegis'" | grep -q 1 || psql -q -c 'create database aegis'
psql -d aegis -v ON_ERROR_STOP=1 -q -f /schema.sql > /dev/null
psql -d aegis -v ON_ERROR_STOP=1 -q -v tune="$(cat $secrets/tune-db-password)" -v intake="$(cat $secrets/intake-db-password)" <<'SQL'
alter role svc_tune   password :'tune';
alter role svc_intake password :'intake';
insert into aegis.tuning_run (asked_by) values ('just security up');
SQL
echo "tables: the database aegis holds $(psql -d aegis -tAc "select count(*) from aegis.falco_tuning") Falco, $(psql -d aegis -tAc "select count(*) from aegis.wazuh_tuning") Wazuh and $(psql -d aegis -tAc "select count(*) from aegis.crowdsec_tuning") CrowdSec starter lessons."
