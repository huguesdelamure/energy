-- Fonctions api.* des pages Europe et Prix (données ENTSO-E). Puissances en MW, prix en EUR/MWh.
-- Idempotent. À exécuter en postgres, puis rejouer 290_role_api.sql.
SET ROLE energy;

-- Pays ayant publié une production dans les 7 derniers jours.
CREATE OR REPLACE FUNCTION api.entsoe_countries()
RETURNS TABLE (code text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.code, d.name FROM raw.area a JOIN raw.domain d ON d.id = a.domain_id
  WHERE a.area_type = 'cty'
    AND EXISTS (SELECT 1 FROM raw.generation g WHERE g.domain_id = a.domain_id AND g.time > now() - interval '7 days')
  ORDER BY a.code
$$;

-- Production horaire moyenne par filière d'un pays (gen), et consommation des filières de stockage (cons).
-- Plage limitée à 32 jours : au-delà, lire l'agrégat journalier.
CREATE OR REPLACE FUNCTION api.country_mix(cty text, t_from timestamptz, t_to timestamptz)
RETURNS TABLE ("time" timestamptz, ptype text, gen double precision, cons double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  -- Sens non publié = 0 (un seul sens par pas jusqu'au 19/12/2024) ; consommation seulement pour le stockage.
  SELECT time_bucket('1 hour', g.time), g.ptype::text, avg(coalesce(g.gen, 0)),
         avg(coalesce(g.cons, CASE WHEN g.ptype IN ('hydro_pumped_storage', 'energy_storage') THEN 0 END))
  FROM raw.generation g JOIN raw.area a ON a.domain_id = g.domain_id AND a.area_type = 'cty'
  WHERE a.code = cty AND g.time >= t_from AND g.time < t_to AND t_to - t_from <= interval '32 days'
    AND (g.gen IS NOT NULL OR g.cons IS NOT NULL)
  GROUP BY 1, 2
  ORDER BY 1, 2
$$;

-- Consommation horaire moyenne d'un pays.
CREATE OR REPLACE FUNCTION api.country_load(cty text, t_from timestamptz, t_to timestamptz)
RETURNS TABLE ("time" timestamptz, mw double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT time_bucket('1 hour', l.time), avg(l.value)
  FROM raw.load l JOIN raw.area a ON a.domain_id = l.domain_id AND a.area_type = 'cty'
  WHERE a.code = cty AND l.time >= t_from AND l.time < t_to AND t_to - t_from <= interval '32 days'
  GROUP BY 1
  ORDER BY 1
$$;

RESET ROLE;
