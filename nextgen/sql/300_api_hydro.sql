-- Fonctions api.* de l'onglet Hydraulique (aménagements RTE, registre ODRÉ, STEP, production annuelle, REMIT,
-- remplissage des réservoirs).
-- STEP ENTSO-E (A75, B10) en France : jusqu'au 19/12/2024 (pas horaire), une heure ne publie qu'un sens, turbinage
-- ou pompage, l'autre est NULL ; une valeur absente vaut donc 0. agg.entsoe_gen_daily moyenne les seules heures non
-- nulles et surestime turbinage et pompage (2019 : 8,7 TWh turbinés au lieu de 5,0) : la STEP est lue ici dans
-- raw.generation, NULL compté 0. Fil de l'eau et lacs sont complets : lus dans l'agrégat.
-- Idempotent. À exécuter en postgres, après sql/012_raw_entsoe_reservoir.sql (raw.reservoir doit exister).
SET ROLE energy;

-- Groupes hydrauliques RTE. Type RTE, sinon type du dernier message REMIT du groupe : les groupes CNR et EDF sans
-- type (GENISSIAT G1, BOLLENE G3...) ne publient pas de production, seulement des indisponibilités.
CREATE OR REPLACE FUNCTION api.hydro_units()
RETURNS TABLE (eic text, name text, kind text, capacity real, in_service_from timestamptz,
               in_service_until timestamptz, rte_type boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.eic, x.name,
         CASE x.ft WHEN 'HYDRO_PUMPED_STORAGE' THEN 'step' WHEN 'HYDRO_WATER_RESERVOIR' THEN 'lac' ELSE 'fil' END,
         x.installed_capacity, x.in_service_from, x.in_service_until, x.production_type IS NOT NULL
  FROM (
    SELECT u.eic, u.name, u.installed_capacity, u.in_service_from, u.in_service_until, u.production_type,
           coalesce(u.production_type, (SELECT m.fuel_type FROM raw.rte_unavailability m
                                        WHERE m.unit_eic = u.eic ORDER BY m.publication DESC LIMIT 1)) AS ft
    FROM raw.rte_unit u
  ) x
  WHERE x.ft IN ('HYDRO_PUMPED_STORAGE', 'HYDRO_WATER_RESERVOIR', 'HYDRO_RUN_OF_RIVER_AND_POUNDAGE')
  ORDER BY x.name
$$;

-- Dernière heure publiée pour au moins 90 % des groupes hydrauliques typés en service (les seuls à publier).
CREATE OR REPLACE FUNCTION api.hydro_last_hour()
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT max(t) FROM (
    SELECT g.time AS t
    FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
    WHERE u.production_type LIKE 'HYDRO%' AND g.time > now() - interval '3 days' AND g.value IS NOT NULL
    GROUP BY g.time
    HAVING count(*) >= 0.9 * (SELECT count(*) FROM raw.rte_unit
                              WHERE production_type LIKE 'HYDRO%' AND in_service_until IS NULL)
  ) x
$$;

-- Production horaire des groupes hydrauliques RTE (8 jours au plus). STEP : négative en pompage.
CREATE OR REPLACE FUNCTION api.hydro_generation_recent(t_from timestamptz, t_to timestamptz)
RETURNS TABLE (eic text, "time" timestamptz, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.time, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE u.production_type LIKE 'HYDRO%' AND g.time >= t_from AND g.time < t_to AND t_to - t_from <= interval '8 days'
  ORDER BY 1, 2
$$;

-- Indisponibilités hydrauliques REMIT en cours ou à venir à as_of : dernière version publiée de chaque message,
-- statut ACTIVE, fin après as_of. Groupes et usines (asset_type PRODUCTION_UNIT). available : minimum annoncé
-- sur les paliers non échus.
CREATE OR REPLACE FUNCTION api.hydro_outages(as_of timestamptz)
RETURNS TABLE (identifier text, version int, unit_eic text, unit_name text, asset_type text, kind text,
               type text, reason text, remarks text, publication timestamptz, start_date timestamptz,
               end_date timestamptz, available real, capacity real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH latest AS (
    SELECT DISTINCT ON (m.identifier) m.*
    FROM raw.rte_unavailability m
    WHERE m.fuel_type IN ('HYDRO_PUMPED_STORAGE', 'HYDRO_WATER_RESERVOIR', 'HYDRO_RUN_OF_RIVER_AND_POUNDAGE')
      AND m.publication <= as_of
    ORDER BY m.identifier, m.publication DESC, m.version DESC
  )
  SELECT l.identifier, l.version, l.unit_eic, l.unit_name, l.asset_type,
         CASE l.fuel_type WHEN 'HYDRO_PUMPED_STORAGE' THEN 'step' WHEN 'HYDRO_WATER_RESERVOIR' THEN 'lac' ELSE 'fil' END,
         l.type, l.reason, l.remarks, l.publication, l.start_date, l.end_date,
         -- Puissance disponible à as_of (palier en cours) ; pour un arrêt à venir, le minimum annoncé. Prendre le
         -- minimum de tous les paliers non échus affichait « arrêté » un groupe qui ne s'arrête que plus tard.
         coalesce(
           (SELECT min(v.available) FROM raw.rte_unavailability_value v
            WHERE v.message_id = l.message_id AND v.start_date <= as_of AND v.end_date > as_of),
           (SELECT min(v.available) FROM raw.rte_unavailability_value v
            WHERE v.message_id = l.message_id AND v.end_date > as_of)),
         l.installed_capacity
  FROM latest l
  WHERE l.status = 'ACTIVE' AND l.end_date > as_of AND l.start_date IS NOT NULL
  ORDER BY l.end_date, l.unit_name
$$;

-- STEP France (ENTSO-E A75) : turbinage, pompage (MW moyens, NULL compté 0) et prix day-ahead FR (EUR/MWh).
-- step = 'hour' : moyennes horaires, 93 jours au plus ; 'day' : moyennes journalières (jour de Paris), bornes à
-- minuit de Paris, 402 jours au plus (400 jours demandés, arrondis aux minuits, plus une heure de changement d'heure).
CREATE OR REPLACE FUNCTION api.hydro_step(t_from timestamptz, t_to timestamptz, step text)
RETURNS TABLE ("time" timestamptz, gen double precision, cons double precision, price double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH g AS (
    SELECT CASE WHEN step = 'hour' THEN time_bucket('1 hour', r.time)
                ELSE (r.time AT TIME ZONE 'Europe/Paris')::date::timestamp AT TIME ZONE 'Europe/Paris' END AS t,
           sum(coalesce(r.gen, 0)::float8 * r.dur) / sum(r.dur) AS gen,
           sum(coalesce(r.cons, 0)::float8 * r.dur) / sum(r.dur) AS cons
    FROM raw.generation r JOIN raw.area a ON a.domain_id = r.domain_id AND a.area_type = 'cty' AND a.code = 'FR'
    WHERE r.ptype = 'hydro_pumped_storage' AND r.time >= t_from AND r.time < t_to
      AND t_to - t_from <= CASE WHEN step = 'hour' THEN interval '93 days' ELSE interval '402 days' END
    GROUP BY 1
  ),
  ph AS (
    SELECT time_bucket('1 hour', q.time) AS t, avg(q.price)::float8 AS price
    FROM (
      SELECT DISTINCT ON (p.time) p.time, p.price
      FROM raw.day_ahead_price p JOIN raw.area a ON a.domain_id = p.domain_id AND a.area_type = 'bzn' AND a.code = 'FR'
      WHERE step = 'hour' AND p.time >= t_from AND p.time < t_to AND t_to - t_from <= interval '93 days'
      ORDER BY p.time, p.dur
    ) q
    GROUP BY 1
  ),
  pd AS (
    SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris' AS t, d.avg AS price
    FROM agg.price_daily d JOIN raw.area a ON a.domain_id = d.domain_id AND a.area_type = 'bzn' AND a.code = 'FR'
    WHERE step = 'day' AND d.day >= (t_from AT TIME ZONE 'Europe/Paris')::date
      AND d.day < (t_to AT TIME ZONE 'Europe/Paris')::date AND t_to - t_from <= interval '402 days'
  ),
  p AS (SELECT * FROM ph UNION ALL SELECT * FROM pd)
  SELECT t, g.gen, g.cons, p.price FROM g FULL JOIN p USING (t)
  ORDER BY 1
$$;

-- Production hydraulique France par jour de Paris, en GWh : fil de l'eau, lacs (agrégat ENTSO-E), STEP turbinage
-- (raw.generation, NULL compté 0). Moyenne du jour x durée du jour (23, 24 ou 25 h).
CREATE OR REPLACE FUNCTION api.hydro_daily_fr()
RETURNS TABLE (day date, fil double precision, lac double precision, step double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH dom AS (SELECT a.domain_id FROM raw.area a WHERE a.area_type = 'cty' AND a.code = 'FR'),
  a AS (
    SELECT d.day,
           sum(d.gen) FILTER (WHERE d.ptype = 'hydro_run_of_river_and_poundage') AS fil,
           sum(d.gen) FILTER (WHERE d.ptype = 'hydro_water_reservoir') AS lac
    FROM agg.entsoe_gen_daily d
    WHERE d.domain_id = (SELECT domain_id FROM dom) AND d.day >= date '2015-01-01'
      AND d.ptype IN ('hydro_run_of_river_and_poundage', 'hydro_water_reservoir')
    GROUP BY 1
  ),
  s AS (
    SELECT (r.time AT TIME ZONE 'Europe/Paris')::date AS day, sum(coalesce(r.gen, 0)::float8 * r.dur) / sum(r.dur) AS step
    FROM raw.generation r
    WHERE r.domain_id = (SELECT domain_id FROM dom) AND r.ptype = 'hydro_pumped_storage'
      AND r.time >= timestamp '2015-01-01' AT TIME ZONE 'Europe/Paris'
    GROUP BY 1
  )
  SELECT x.day, x.fil * x.h / 1000, x.lac * x.h / 1000, x.step * x.h / 1000
  FROM (
    SELECT day, a.fil, a.lac, s.step,
           extract(epoch FROM ((day + 1)::timestamp AT TIME ZONE 'Europe/Paris')
                              - (day::timestamp AT TIME ZONE 'Europe/Paris'))::float8 / 3600 AS h
    FROM a FULL JOIN s USING (day)
  ) x
  ORDER BY 1
$$;

-- Installations hydrauliques ODRÉ de 50 MW et plus, instantané le plus récent ('current' s'il existe), placées au
-- centre de leur commune.
CREATE OR REPLACE FUNCTION api.hydro_installations()
RETURNS TABLE (name text, commune text, departement text, lat double precision, lon double precision,
               technology text, mw double precision, commissioning date, eic text, gwh_year double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  -- ODRÉ découpe une centrale en lignes « …-6 », « …-3 » (ensembles de groupes) : regroupées par centrale avant le
  -- seuil de 50 MW (Les Brévières : 64 + 32 MW). Commune, technologie et EIC : ceux de la plus grosse ligne.
  WITH o AS (
    SELECT regexp_replace(o.name, '-\d+$', '') AS plant, o.*
    FROM raw.odre_installation o
    WHERE o.filiere_code = 'HYDLQ' AND o.name IS NOT NULL  -- sans nom : pas de centrale à quoi les rattacher
      AND o.snapshot = coalesce(
        (SELECT 'current'::text WHERE EXISTS (SELECT FROM raw.odre_installation WHERE snapshot = 'current')),
        (SELECT z.snapshot FROM raw.odre_installation z WHERE z.filiere_code = 'HYDLQ' ORDER BY z.year DESC LIMIT 1))
  ), g AS (
    SELECT o.plant, sum(o.kw_installed) AS kw, sum(o.kwh_year) AS kwh, min(o.commissioning) AS commissioning,
           (array_agg(o.insee ORDER BY o.kw_installed DESC NULLS LAST))[1] AS insee,
           (array_agg(o.commune ORDER BY o.kw_installed DESC NULLS LAST))[1] AS commune,
           (array_agg(o.departement ORDER BY o.kw_installed DESC NULLS LAST))[1] AS departement,
           (array_agg(o.technology ORDER BY o.kw_installed DESC NULLS LAST))[1] AS technology,
           (array_agg(o.eic ORDER BY o.kw_installed DESC NULLS LAST))[1] AS eic
    FROM o GROUP BY o.plant
    HAVING sum(o.kw_installed) >= 50000
  )
  SELECT g.plant, g.commune, g.departement, c.lat, c.lon, g.technology, g.kw / 1000, g.commissioning, g.eic, g.kwh / 1e6
  FROM g LEFT JOIN raw.commune c ON c.insee = g.insee
  ORDER BY g.kw DESC, g.plant
$$;

-- Usines hydrauliques connues seulement par REMIT (messages au niveau de l'usine, sans groupe dans raw.rte_unit,
-- ex. MALGOVERT) : nom, type et capacité du dernier message. RTE n'en publie pas la production.
CREATE OR REPLACE FUNCTION api.hydro_remit_plants()
RETURNS TABLE (eic text, name text, kind text, capacity real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (m.unit_eic) m.unit_eic, m.unit_name,
         CASE m.fuel_type WHEN 'HYDRO_PUMPED_STORAGE' THEN 'step' WHEN 'HYDRO_WATER_RESERVOIR' THEN 'lac' ELSE 'fil' END,
         m.installed_capacity
  FROM raw.rte_unavailability m
  WHERE m.fuel_type IN ('HYDRO_PUMPED_STORAGE', 'HYDRO_WATER_RESERVOIR', 'HYDRO_RUN_OF_RIVER_AND_POUNDAGE')
    AND m.unit_eic IS NOT NULL AND NOT EXISTS (SELECT 1 FROM raw.rte_unit u WHERE u.eic = m.unit_eic)
  ORDER BY m.unit_eic, m.publication DESC
$$;

-- Remplissage hebdomadaire des réservoirs (ENTSO-E A72, MWh) des pays demandés.
CREATE OR REPLACE FUNCTION api.hydro_reservoirs(codes text[])
RETURNS TABLE (country text, "time" timestamptz, mwh double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.code, r.time, r.mwh::float8
  FROM raw.reservoir r JOIN raw.area a ON a.domain_id = r.domain_id AND a.area_type = 'cty'
  WHERE a.code = ANY(codes)
  ORDER BY 1, 2
$$;

-- Pays dont le remplissage est collecté, avec la dernière semaine publiée.
CREATE OR REPLACE FUNCTION api.hydro_reservoir_countries()
RETURNS TABLE (country text, name text, last timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT a.code, d.name, max(r.time)
  FROM raw.reservoir r JOIN raw.area a ON a.domain_id = r.domain_id AND a.area_type = 'cty'
  JOIN raw.domain d ON d.id = r.domain_id
  GROUP BY 1, 2
  ORDER BY 1
$$;

RESET ROLE;
