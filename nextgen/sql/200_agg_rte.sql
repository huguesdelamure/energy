-- Agrégats journaliers de la production RTE par unité (jour civil Europe/Paris).
-- TimescaleDB édition Apache : pas d'agrégat continu, table remplie par agg.refresh_rte_unit_daily().
-- Idempotent. À exécuter en postgres.
SET ROLE energy;

CREATE SCHEMA IF NOT EXISTS agg;

CREATE TABLE IF NOT EXISTS agg.rte_unit_daily (
  day     date NOT NULL,
  unit_id int  NOT NULL REFERENCES raw.rte_unit,
  mw_avg  real,             -- moyenne des pas publiés
  mw_min  real,
  mw_max  real,
  mwh     double precision, -- somme des pas horaires
  steps   smallint,         -- nombre de pas publiés (23, 24 ou 25 selon l'heure d'été)
  PRIMARY KEY (unit_id, day)
);
CREATE INDEX IF NOT EXISTS rte_unit_daily_day ON agg.rte_unit_daily (day);

-- Recalcule les jours à partir de since (inclus). Le pas RTE est horaire : mwh = somme des valeurs.
-- until (exclu) borne le travail pour le remplissage initial par tranches.
CREATE OR REPLACE FUNCTION agg.refresh_rte_unit_daily(since date, until date DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM agg.rte_unit_daily WHERE day >= since AND (until IS NULL OR day < until);
  INSERT INTO agg.rte_unit_daily (day, unit_id, mw_avg, mw_min, mw_max, mwh, steps)
  SELECT (g.time AT TIME ZONE 'Europe/Paris')::date, g.unit_id,
         avg(g.value), min(g.value), max(g.value), sum(g.value), count(g.value)
  FROM raw.rte_generation g
  WHERE g.time >= (since::timestamp AT TIME ZONE 'Europe/Paris')
    AND (until IS NULL OR g.time < (until::timestamp AT TIME ZONE 'Europe/Paris'))
    AND g.value IS NOT NULL
  GROUP BY 1, 2;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

RESET ROLE;
