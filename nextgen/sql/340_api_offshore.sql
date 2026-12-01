-- Fonctions api.* de l'onglet Éolien en mer et du parc solaire suivi par RTE : groupes RTE WIND_OFFSHORE et SOLAR.
-- Capacité : RTE, sinon registre ODRÉ courant (rapproché par EIC ; RTE ne la publie pas pour tous les groupes).
-- Paramètres préfixés p_. Idempotent. À exécuter en postgres, après 200_agg_rte.sql et 310_api_thermal.sql.
SET ROLE energy;
DROP FUNCTION IF EXISTS api.offshore_daily();

CREATE OR REPLACE FUNCTION api.offshore_units()
RETURNS TABLE (eic text, name text, kind text, capacity double precision, capacity_source text, commune text,
               departement text, commissioning date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, u.name, api.thermal_kind(u.production_type), coalesce(u.installed_capacity, o.kw / 1000),
         CASE WHEN u.installed_capacity IS NOT NULL THEN 'RTE' WHEN o.kw IS NOT NULL THEN 'ODRÉ' END,
         o.commune, o.departement, o.commissioning
  FROM raw.rte_unit u
  LEFT JOIN LATERAL (
    SELECT i.kw_installed AS kw, i.commune, i.departement, i.commissioning
    FROM raw.odre_installation i WHERE i.eic = u.eic AND i.snapshot = 'current'
    ORDER BY i.kw_installed DESC NULLS LAST LIMIT 1
  ) o ON true
  WHERE u.production_type IN ('WIND_OFFSHORE', 'SOLAR') AND u.in_service_until IS NULL
  ORDER BY u.name
$$;

-- Production publiée avec le signe inversé du 01/08 au 19/09/2023 (Banc de Guérande, Saint-Brieuc : jusqu'à -238 MW,
-- qu'un parc ne peut pas consommer ; ailleurs le minimum est de quelques MW d'auxiliaires) : sous -10 MW, valeur opposée.
CREATE OR REPLACE FUNCTION api.offshore_mw(p_value real)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $$ SELECT (CASE WHEN p_value < -10 THEN -p_value ELSE p_value END)::float8 $$;

-- Production journalière (jour de Paris) : énergie, moyenne, heures publiées. Agrégat, sauf la période au signe
-- inversé, recalculée depuis les heures.
CREATE OR REPLACE FUNCTION api.offshore_daily(p_from date DEFAULT '2015-01-01', p_to date DEFAULT 'infinity')
RETURNS TABLE (eic text, day date, mwh double precision, mw_avg double precision, hours int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, d.day, d.mwh, d.mw_avg::float8, d.steps::int
  FROM agg.rte_unit_daily d JOIN raw.rte_unit u ON u.id = d.unit_id
  WHERE u.production_type = 'WIND_OFFSHORE' AND d.mwh IS NOT NULL AND d.day >= p_from AND d.day < p_to
    AND d.day NOT BETWEEN '2023-08-01' AND '2023-09-19'
  UNION ALL
  SELECT u.eic, (g.time AT TIME ZONE 'Europe/Paris')::date, sum(api.offshore_mw(g.value)), avg(api.offshore_mw(g.value)),
         count(*)::int
  FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE u.production_type = 'WIND_OFFSHORE' AND g.value IS NOT NULL
    AND g.time >= '2023-08-01 00:00 Europe/Paris' AND g.time < '2023-09-20 00:00 Europe/Paris'
    AND (g.time AT TIME ZONE 'Europe/Paris')::date >= p_from AND (g.time AT TIME ZONE 'Europe/Paris')::date < p_to
  GROUP BY 1, 2
  ORDER BY 2, 1
$$;

-- Production des groupes éoliens en mer, MW moyens. 'hour' : 93 jours au plus ; 'day' : jour de Paris, 402 jours.
CREATE OR REPLACE FUNCTION api.offshore_production(p_from timestamptz, p_to timestamptz, p_step text)
RETURNS TABLE (eic text, "time" timestamptz, mw double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.time, api.offshore_mw(g.value)
  FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE p_step = 'hour' AND u.production_type = 'WIND_OFFSHORE' AND g.value IS NOT NULL
    AND g.time >= p_from AND g.time < p_to AND p_to - p_from <= interval '93 days'
  UNION ALL
  SELECT d.eic, d.day::timestamp AT TIME ZONE 'Europe/Paris', d.mw_avg
  FROM api.offshore_daily((p_from AT TIME ZONE 'Europe/Paris')::date, (p_to AT TIME ZONE 'Europe/Paris')::date) d
  WHERE p_step = 'day' AND p_to - p_from <= interval '402 days'
  ORDER BY 2, 1
$$;

RESET ROLE;
