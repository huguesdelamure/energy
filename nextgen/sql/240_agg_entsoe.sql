-- Production ENTSO-E agrégée par jour civil (Europe/Paris), domaine et filière, pour les périodes longues.
-- Moyenne des moyennes horaires (les pas de 15, 30 et 60 min coexistent) ; hours = heures publiées, pour ne pas
-- lire un jour incomplet comme un jour faible. La consommation A65 est rangée sous ptype = 'total'.
-- Idempotent. À exécuter en postgres, puis rejouer 290_role_api.sql.
SET ROLE energy;

CREATE TABLE IF NOT EXISTS agg.entsoe_gen_daily (
  day       date NOT NULL,
  domain_id smallint NOT NULL,
  ptype     production_type NOT NULL,
  gen       double precision,   -- MW moyens produits
  cons      double precision,   -- MW moyens consommés (pompage, stockage)
  hours     smallint NOT NULL,
  PRIMARY KEY (domain_id, ptype, day)
);

CREATE OR REPLACE FUNCTION agg.refresh_entsoe_gen_daily(since date, until date DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  m bigint;
  stop date := coalesce(until, (now() AT TIME ZONE 'Europe/Paris')::date + 1);
  t0 timestamptz := since::timestamp AT TIME ZONE 'Europe/Paris';
  t1 timestamptz := stop::timestamp AT TIME ZONE 'Europe/Paris';
BEGIN
  DELETE FROM agg.entsoe_gen_daily WHERE day >= since AND day < stop;
  INSERT INTO agg.entsoe_gen_daily (day, domain_id, ptype, gen, cons, hours)
  SELECT (h.t AT TIME ZONE 'Europe/Paris')::date, h.domain_id, h.ptype, avg(h.gen), avg(h.cons), count(*)
  FROM (
    -- Sens non publié = 0 (un seul sens par pas jusqu'au 19/12/2024, voir raw.gen_hourly) ; la consommation
    -- n'est complétée que pour le stockage, les autres filières n'en publient pas toujours.
    SELECT time_bucket('1 hour', g.time) AS t, g.domain_id, g.ptype, avg(coalesce(g.gen, 0)) AS gen,
           avg(coalesce(g.cons, CASE WHEN g.ptype IN ('hydro_pumped_storage', 'energy_storage') THEN 0 END)) AS cons
    FROM raw.generation g
    WHERE g.time >= t0 AND g.time < t1 AND (g.gen IS NOT NULL OR g.cons IS NOT NULL)
    GROUP BY 1, 2, 3
  ) h
  GROUP BY 1, 2, 3;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO agg.entsoe_gen_daily (day, domain_id, ptype, gen, cons, hours)
  SELECT (h.t AT TIME ZONE 'Europe/Paris')::date, h.domain_id, 'total', avg(h.mw), NULL, count(*)
  FROM (
    SELECT time_bucket('1 hour', l.time) AS t, l.domain_id, avg(l.value) AS mw
    FROM raw.load l WHERE l.time >= t0 AND l.time < t1
    GROUP BY 1, 2
  ) h
  GROUP BY 1, 2;
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END $$;

-- Lecture par l'API : production et consommation journalières d'un pays (consommation sous ptype 'total').
CREATE OR REPLACE FUNCTION api.country_mix_daily(cty text, d_from date, d_to date)
RETURNS TABLE (day date, ptype text, gen double precision, cons double precision, hours smallint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT d.day, d.ptype::text, d.gen, d.cons, d.hours
  FROM agg.entsoe_gen_daily d JOIN raw.area a ON a.domain_id = d.domain_id AND a.area_type = 'cty'
  WHERE a.code = cty AND d.day >= d_from AND d.day < d_to
  ORDER BY 1, 2
$$;

RESET ROLE;
