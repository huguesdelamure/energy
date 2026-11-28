-- Rôle de l'API nextgen : EXECUTE sur api.* et sur les fonctions publiées des dashboards Grafana (entsoe, rte,
-- ember, odre, map : toutes SECURITY DEFINER à search_path fixe, réutilisées telles quelles pour rester iso avec
-- Grafana). Jamais de lecture directe de raw.* ni agg.*.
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
-- Dates renvoyées en heure de Paris (jours de l'année, minuits des agrégats) quel que soit le réglage du serveur.
ALTER ROLE energy_api SET TimeZone = 'Europe/Paris';

GRANT CONNECT ON DATABASE energy TO energy_api;
REVOKE ALL ON SCHEMA raw, agg FROM energy_api;
GRANT USAGE ON SCHEMA api TO energy_api;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA api FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA api TO energy_api;
GRANT USAGE ON SCHEMA entsoe, rte, ember, odre, map TO energy_api;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA entsoe, rte, ember, odre, map TO energy_api;
-- Fonctions api.* créées plus tard : EXECUTE pour energy_api sans attendre ce script. (Un REVOKE ... FROM PUBLIC
-- par schéma serait sans effet ; PUBLIC n'a de toute façon pas USAGE sur api, donc ne peut rien y exécuter.)
ALTER DEFAULT PRIVILEGES FOR ROLE energy IN SCHEMA api GRANT EXECUTE ON FUNCTIONS TO energy_api;
