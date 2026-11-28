-- Prix day-ahead (EUR/MWh) par zone de prix : lecture fine, agrégat journalier, heures négatives.
-- Pas de 60 min jusqu'au 30/09/2025, 15 min ensuite ; sur la bascule, la résolution la plus fine l'emporte.
-- Idempotent. À exécuter en postgres, puis rejouer 290_role_api.sql.
SET ROLE energy;

-- Jour civil Europe/Paris = jour de livraison du couplage SDAC (CET/CEST).
CREATE TABLE IF NOT EXISTS agg.price_daily (
  day       date NOT NULL,
  domain_id smallint NOT NULL,
  avg       double precision,   -- moyenne pondérée par la durée (prix base)
  min       double precision,
  max       double precision,
  neg_hours double precision,   -- heures à prix strictement négatif (un quart d'heure = 0,25)
  hours     double precision,   -- heures publiées
  PRIMARY KEY (domain_id, day)
);

CREATE OR REPLACE FUNCTION agg.refresh_price_daily(since date, until date DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  stop date := coalesce(until, (now() AT TIME ZONE 'Europe/Paris')::date + 2);
BEGIN
  DELETE FROM agg.price_daily WHERE day >= since AND day < stop;
  INSERT INTO agg.price_daily (day, domain_id, avg, min, max, neg_hours, hours)
  SELECT (p.time AT TIME ZONE 'Europe/Paris')::date, p.domain_id,
         sum(p.price * p.dur) / sum(p.dur), min(p.price), max(p.price),
         sum(p.dur) FILTER (WHERE p.price < 0) / 60.0, sum(p.dur) / 60.0
  FROM (
    SELECT DISTINCT ON (domain_id, time) time, domain_id, dur, price
    FROM raw.day_ahead_price
    WHERE time >= since::timestamp AT TIME ZONE 'Europe/Paris' AND time < stop::timestamp AT TIME ZONE 'Europe/Paris'
    ORDER BY domain_id, time, dur
  ) p
  GROUP BY 1, 2;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Zones de prix publiées dans les 7 derniers jours (d'après l'agrégat), avec leur dernier jour.
DROP FUNCTION IF EXISTS api.price_zones();
CREATE FUNCTION api.price_zones()
RETURNS TABLE (code text, name text, last date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.code, d.name, max(p.day)
  FROM raw.area a JOIN raw.domain d ON d.id = a.domain_id JOIN agg.price_daily p ON p.domain_id = a.domain_id
  WHERE a.area_type = 'bzn' AND p.day > (now() AT TIME ZONE 'Europe/Paris')::date - 7
  GROUP BY 1, 2
  ORDER BY 1
$$;

-- Prix à la résolution publiée (15 ou 60 min), 32 jours au plus.
CREATE OR REPLACE FUNCTION api.prices(zones text[], t_from timestamptz, t_to timestamptz)
RETURNS TABLE (zone text, "time" timestamptz, dur smallint, price real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (a.code, p.time) a.code, p.time, p.dur, p.price
  FROM raw.area a JOIN raw.day_ahead_price p ON p.domain_id = a.domain_id
  WHERE a.area_type = 'bzn' AND a.code = ANY(zones) AND p.time >= t_from AND p.time < t_to
    AND t_to - t_from <= interval '32 days'
  ORDER BY a.code, p.time, p.dur
$$;

-- Prix journaliers par zone.
CREATE OR REPLACE FUNCTION api.prices_daily(zones text[], d_from date, d_to date)
RETURNS TABLE (zone text, day date, avg double precision, min double precision, max double precision,
               neg_hours double precision, hours double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.code, d.day, d.avg, d.min, d.max, d.neg_hours, d.hours
  FROM raw.area a JOIN agg.price_daily d ON d.domain_id = a.domain_id
  WHERE a.area_type = 'bzn' AND a.code = ANY(zones) AND d.day >= d_from AND d.day < d_to
  ORDER BY 1, 2
$$;

RESET ROLE;
