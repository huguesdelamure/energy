-- Production par pays et filière moyennée par la base, pour les longues périodes de la page Cartes : lire les pas
-- publiés (quart d'heure) sur 400 jours pour 12 pays x 6 filières chargeait des millions de lignes dans l'API.
-- Même format que entsoe.generation_per_countries (time, « CC filière », kW) ; sens non publié compté 0.
-- Idempotent. À exécuter en postgres.
SET ROLE energy;

CREATE OR REPLACE FUNCTION api.generation_hourly(countries text[], ptypes text[], t_from timestamptz, t_to timestamptz)
RETURNS TABLE ("time" timestamptz, metric text, value double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT time_bucket('1 hour', g.time), a.code || ' ' || g.ptype, avg(coalesce(g.gen, 0)) * 1000
  FROM raw.generation g JOIN raw.area a ON a.domain_id = g.domain_id AND a.area_type = 'cty'
  WHERE a.code = ANY(countries) AND g.ptype::text = ANY(ptypes)
    AND g.time >= t_from AND g.time < t_to AND t_to - t_from <= interval '93 days'
    AND (g.gen IS NOT NULL OR g.cons IS NOT NULL)
  GROUP BY 1, 2
  ORDER BY 1
$$;

-- Moyennes journalières (jour civil de Paris) depuis agg.entsoe_gen_daily.
CREATE OR REPLACE FUNCTION api.generation_daily(countries text[], ptypes text[], t_from timestamptz, t_to timestamptz)
RETURNS TABLE ("time" timestamptz, metric text, value double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris', a.code || ' ' || d.ptype, d.gen * 1000
  FROM agg.entsoe_gen_daily d JOIN raw.area a ON a.domain_id = d.domain_id AND a.area_type = 'cty'
  WHERE a.code = ANY(countries) AND d.ptype::text = ANY(ptypes) AND d.gen IS NOT NULL
    AND d.day >= (t_from AT TIME ZONE 'Europe/Paris')::date AND d.day < (t_to AT TIME ZONE 'Europe/Paris')::date
    AND t_to - t_from <= interval '7400 days'
  ORDER BY 1
$$;

RESET ROLE;
