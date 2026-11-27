-- Rôle de l'API nextgen : EXECUTE sur api.* seulement, jamais de lecture directe de raw.* ni agg.*.
-- Mot de passe posé hors dépôt : ALTER ROLE energy_api PASSWORD '...' (fichier /etc/energy/api.pgpass).
-- Idempotent. À exécuter en postgres, après les fichiers 2xx.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'energy_api') THEN
    CREATE ROLE energy_api LOGIN CONNECTION LIMIT 8;
  END IF;
END $$;

ALTER ROLE energy_api SET default_transaction_read_only = on;
ALTER ROLE energy_api SET statement_timeout = '15s';
ALTER ROLE energy_api SET search_path = pg_catalog;

GRANT CONNECT ON DATABASE energy TO energy_api;
REVOKE ALL ON SCHEMA raw, agg FROM energy_api;
GRANT USAGE ON SCHEMA api TO energy_api;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA api FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA api TO energy_api;
