-- Fonctions api.* de la page Unités (RTE par unité, ENTSO-E par unité).
-- Corrigent deux défauts des fonctions Grafana reprises :
--  * rte.generation_per_units_delta et rte.generation_per_units_of_production_type comparent
--    u.production_type à upper(production_type) : le paramètre est masqué par la colonne, le filtre est toujours
--    vrai et toutes les unités sortent, quel que soit le type demandé ;
--  * entsoe.cum_histo_per_unit normalise par max(gen) historique, recalculé à chaque ligne (11 s pour une unité
--    sur 7 jours) et faussé par des valeurs aberrantes (32767 MW) dans raw.generation_unit.
-- Idempotent. À exécuter en postgres, puis rejouer 290_role_api.sql.
SET ROLE energy;

-- Unités RTE d'un type de production (types en minuscules, comme rte.production_types_with_units).
CREATE OR REPLACE FUNCTION api.rte_units(ptype text)
RETURNS TABLE (eic text, name text, capacity real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, u.name, u.installed_capacity FROM raw.rte_unit u
  WHERE u.production_type = upper(ptype) ORDER BY u.name
$$;

-- Production horaire par unité d'un type (31 jours au plus).
CREATE OR REPLACE FUNCTION api.rte_units_generation(ptype text, t_from timestamptz, t_to timestamptz)
RETURNS TABLE (eic text, "time" timestamptz, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.time, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE u.production_type = upper(ptype) AND g.time >= t_from AND g.time < t_to
    AND t_to - t_from <= interval '32 days'
  ORDER BY 1, 2
$$;

-- Capacité de référence des unités ENTSO-E : capacité déclarée, sinon quantile 99,9 % de la production des trois
-- dernières années (les valeurs aberrantes >= 32767 MW écartées).
CREATE OR REPLACE FUNCTION api.entsoe_unit_capacity(units text[])
RETURNS TABLE (eic text, capacity double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, coalesce(u.capacity, (
    SELECT percentile_cont(0.999) WITHIN GROUP (ORDER BY g.gen) FROM raw.generation_unit g
    WHERE g.unit_id = u.id AND g.time > now() - interval '3 years' AND g.gen < 32767))
  FROM raw.unit u WHERE u.eic = ANY(units)
$$;

RESET ROLE;
