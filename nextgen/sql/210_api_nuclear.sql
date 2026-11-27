-- Fonctions api.* du parc nucléaire, appelées par l'API nextgen (rôle energy_api, EXECUTE seul).
-- « Dernière version » d'une indisponibilité = même règle que raw.rte_segments : dernière publication
-- par identifier à la date as_of, versions DISMISSED exclues.
-- Idempotent. À exécuter en postgres.
SET ROLE energy;

CREATE SCHEMA IF NOT EXISTS api;

-- Tranches nucléaires connues, avec leurs bornes d'activité (Fessenheim : in_service_until renseigné).
CREATE OR REPLACE FUNCTION api.nuclear_units()
RETURNS TABLE (eic text, name text, capacity real, in_service_from timestamptz, in_service_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, u.name, u.installed_capacity, u.in_service_from, u.in_service_until
  FROM raw.rte_unit u WHERE u.production_type = 'NUCLEAR' ORDER BY u.name
$$;

-- Paliers de disponibilité (une ligne par palier de la dernière version), avec type et motif.
CREATE OR REPLACE FUNCTION api.nuclear_segments(t_from timestamptz, t_to timestamptz, as_of timestamptz DEFAULT now())
RETURNS TABLE (eic text, s timestamptz, e timestamptz, available real, type text, reason text, remarks text,
               identifier text, version int, publication timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH latest AS (
    SELECT DISTINCT ON (m.identifier) m.*
    FROM raw.rte_unavailability m
    WHERE m.publication <= as_of AND m.unit_eic = ANY(raw.rte_nuclear_eics())
    ORDER BY m.identifier, m.publication DESC, m.version DESC
  )
  SELECT l.unit_eic, v.start_date, v.end_date, v.available, l.type, l.reason, l.remarks,
         l.identifier, l.version, l.publication
  FROM latest l JOIN raw.rte_unavailability_value v USING (message_id)
  WHERE l.status IS DISTINCT FROM 'DISMISSED' AND v.end_date > t_from AND v.start_date < t_to
  ORDER BY l.unit_eic, v.start_date
$$;

-- Dernière heure dont la production est publiée pour au moins 90 % des tranches en service.
CREATE OR REPLACE FUNCTION api.nuclear_last_hour()
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT max(t) FROM (
    SELECT g.time AS t
    FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
    WHERE u.production_type = 'NUCLEAR' AND g.time > now() - interval '3 days' AND g.value IS NOT NULL
    GROUP BY g.time
    HAVING count(*) >= 0.9 * (SELECT count(*) FROM raw.rte_unit
                              WHERE production_type = 'NUCLEAR' AND in_service_until IS NULL)
  ) x
$$;

-- Production de chaque tranche à un pas horaire donné.
CREATE OR REPLACE FUNCTION api.nuclear_generation_at(t timestamptz)
RETURNS TABLE (eic text, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE u.production_type = 'NUCLEAR' AND g.time = t
$$;

-- Production horaire de chaque tranche sur une plage courte (mur des tranches, 24 h).
CREATE OR REPLACE FUNCTION api.nuclear_generation_recent(t_from timestamptz, t_to timestamptz)
RETURNS TABLE (eic text, "time" timestamptz, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.time, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE u.production_type = 'NUCLEAR' AND g.time >= t_from AND g.time < t_to AND t_to - t_from <= interval '8 days'
  ORDER BY u.eic, g.time
$$;

-- Production totale du parc : horaire, ou moyenne journalière depuis agg.rte_unit_daily.
CREATE OR REPLACE FUNCTION api.nuclear_generation(t_from timestamptz, t_to timestamptz, step text)
RETURNS TABLE ("time" timestamptz, mw double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT g.time, sum(g.value) FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE step = 'hour' AND u.production_type = 'NUCLEAR' AND g.time >= t_from AND g.time < t_to
  GROUP BY 1
  UNION ALL
  SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris', sum(d.mw_avg)
  FROM agg.rte_unit_daily d JOIN raw.rte_unit u ON u.id = d.unit_id
  WHERE step = 'day' AND u.production_type = 'NUCLEAR'
    AND d.day >= (t_from AT TIME ZONE 'Europe/Paris')::date AND d.day < (t_to AT TIME ZONE 'Europe/Paris')::date
  GROUP BY 1
  ORDER BY 1
$$;

-- Production d'une tranche : horaire ou journalière (moyenne, min, max).
CREATE OR REPLACE FUNCTION api.unit_generation(unit_eic text, t_from timestamptz, t_to timestamptz, step text)
RETURNS TABLE ("time" timestamptz, mw real, mw_min real, mw_max real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT g.time, g.value, g.value, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE step = 'hour' AND u.eic = unit_eic AND g.time >= t_from AND g.time < t_to
  UNION ALL
  SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris', d.mw_avg, d.mw_min, d.mw_max
  FROM agg.rte_unit_daily d JOIN raw.rte_unit u ON u.id = d.unit_id
  WHERE step = 'day' AND u.eic = unit_eic
    AND d.day >= (t_from AT TIME ZONE 'Europe/Paris')::date AND d.day < (t_to AT TIME ZONE 'Europe/Paris')::date
  ORDER BY 1
$$;

-- Disponibilité agrégée du parc en escalier, telle que connue à as_of.
CREATE OR REPLACE FUNCTION api.nuclear_availability(t_from timestamptz, t_to timestamptz, as_of timestamptz DEFAULT now())
RETURNS TABLE ("time" timestamptz, mw double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT t, available FROM raw.rte_availability_sum(as_of, raw.rte_nuclear_eics(), t_from, t_to)
$$;

-- Disponibilité d'une tranche en escalier, telle que connue à as_of.
CREATE OR REPLACE FUNCTION api.unit_availability(unit_eic text, t_from timestamptz, t_to timestamptz, as_of timestamptz DEFAULT now())
RETURNS TABLE ("time" timestamptz, mw double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT t, available FROM raw.rte_availability(as_of, ARRAY[unit_eic], t_from, t_to) ORDER BY t
$$;

-- Messages REMIT d'une tranche recouvrant la plage, toutes versions.
CREATE OR REPLACE FUNCTION api.unit_outages(unit_eic text, t_from timestamptz, t_to timestamptz)
RETURNS TABLE (identifier text, version int, type text, status text, publication timestamptz,
               start_date timestamptz, end_date timestamptz, available real, reason text, remarks text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT identifier, version, type, status, "update", start, "end", cap, reason, remarks
  FROM raw.rte_unav_rows(ARRAY[unit_eic], t_from, t_to)
$$;

RESET ROLE;
