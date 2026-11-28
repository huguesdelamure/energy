-- Fonctions api.* de l'onglet Thermique : groupes RTE hors nucléaire et hydraulique (gaz, charbon, fioul,
-- biomasse, autres, stockage, éolien en mer, solaire), indisponibilités REMIT, production du parc et prix
-- day-ahead, production annuelle cumulée.
-- Types : FOSSIL_GAS gaz, FOSSIL_HARD_COAL charbon, FOSSIL_OIL fioul, BIOMASS biomasse, OTHER autre,
-- ENERGY_STORAGE stockage, WIND_OFFSHORE eolien_mer, SOLAR solaire. MARINE (RANCE, REMIT seul) n'en fait pas partie.
-- Paramètres préfixés p_ : jamais confondus avec une colonne.
-- Idempotent. À exécuter en postgres, après nextgen/sql/200_agg_rte.sql et 250_api_prices.sql (agg.price_daily).
SET ROLE energy;

-- Sans SET search_path (le corps ne lit aucun objet) : reste inlinable dans les requêtes qui l'appellent.
CREATE OR REPLACE FUNCTION api.thermal_kind(p_fuel text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_fuel
    WHEN 'FOSSIL_GAS' THEN 'gaz' WHEN 'FOSSIL_HARD_COAL' THEN 'charbon' WHEN 'FOSSIL_OIL' THEN 'fioul'
    WHEN 'BIOMASS' THEN 'biomasse' WHEN 'OTHER' THEN 'autre' WHEN 'ENERGY_STORAGE' THEN 'stockage'
    WHEN 'WIND_OFFSHORE' THEN 'eolien_mer' WHEN 'SOLAR' THEN 'solaire' END
$$;

-- Groupes RTE de ces filières. Type RTE, sinon type du dernier message REMIT du groupe (SPEM pointe, CYCOFOS PL2,
-- DOPPLER CHEVIRE G1, FR-GA-MORANT1 : jamais de production publiée). last_remit : dernière publication REMIT du
-- groupe, sert à écarter les groupes sans type disparus (FR-GA-MORANT1, dernier message en 2015).
CREATE OR REPLACE FUNCTION api.thermal_units()
RETURNS TABLE (eic text, name text, kind text, capacity real, in_service_from timestamptz,
               in_service_until timestamptz, rte_type boolean, last_remit timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT x.eic, x.name, api.thermal_kind(x.ft), x.installed_capacity, x.in_service_from, x.in_service_until,
         x.production_type IS NOT NULL, x.last_remit
  FROM (
    SELECT u.eic, u.name, u.installed_capacity, u.in_service_from, u.in_service_until, u.production_type,
           coalesce(u.production_type, (SELECT m.fuel_type FROM raw.rte_unavailability m
                                        WHERE m.unit_eic = u.eic ORDER BY m.publication DESC LIMIT 1)) AS ft,
           (SELECT max(m.publication) FROM raw.rte_unavailability m WHERE m.unit_eic = u.eic) AS last_remit
    FROM raw.rte_unit u
  ) x
  WHERE api.thermal_kind(x.ft) IS NOT NULL
  ORDER BY x.name
$$;

-- Dernière heure publiée pour au moins 90 % des groupes typés en service de ces filières.
CREATE OR REPLACE FUNCTION api.thermal_last_hour()
RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT max(t) FROM (
    SELECT g.time AS t
    FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
    WHERE api.thermal_kind(u.production_type) IS NOT NULL AND g.time > now() - interval '3 days'
      AND g.value IS NOT NULL
    GROUP BY g.time
    HAVING count(*) >= 0.9 * (SELECT count(*) FROM raw.rte_unit
                              WHERE api.thermal_kind(production_type) IS NOT NULL AND in_service_until IS NULL)
  ) x
$$;

-- Production horaire des groupes (8 jours au plus). Stockage et quelques groupes « autre » : négative en charge.
CREATE OR REPLACE FUNCTION api.thermal_generation_recent(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (eic text, "time" timestamptz, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT u.eic, g.time, g.value FROM raw.rte_generation g JOIN raw.rte_unit u ON u.id = g.unit_id
  WHERE api.thermal_kind(u.production_type) IS NOT NULL AND g.time >= p_from AND g.time < p_to
    AND p_to - p_from <= interval '8 days'
  ORDER BY 1, 2
$$;

-- Indisponibilités REMIT en cours ou à venir à p_as_of : dernière version publiée de chaque message, statut
-- ACTIVE, fin après p_as_of. Groupes (GENERATION_UNIT) et centrales (PRODUCTION_UNIT : la plupart des messages
-- gaz récents, BAYET, PONT SUR SAMBRE, SAINT AVOLD...). available : minimum annoncé sur les paliers non échus.
CREATE OR REPLACE FUNCTION api.thermal_outages(p_as_of timestamptz)
RETURNS TABLE (identifier text, version int, unit_eic text, unit_name text, asset_type text, kind text,
               type text, reason text, remarks text, publication timestamptz, start_date timestamptz,
               end_date timestamptz, available real, capacity real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH latest AS (
    SELECT DISTINCT ON (m.identifier) m.*
    FROM raw.rte_unavailability m
    WHERE m.fuel_type IN ('FOSSIL_GAS', 'FOSSIL_HARD_COAL', 'FOSSIL_OIL', 'BIOMASS', 'OTHER', 'ENERGY_STORAGE',
                          'WIND_OFFSHORE', 'SOLAR')
      AND m.publication <= p_as_of
    ORDER BY m.identifier, m.publication DESC, m.version DESC
  )
  SELECT l.identifier, l.version, l.unit_eic, l.unit_name, l.asset_type, api.thermal_kind(l.fuel_type),
         l.type, l.reason, l.remarks, l.publication, l.start_date, l.end_date,
         -- Disponible au palier en cours ; pour un arrêt à venir, le minimum annoncé (comme api.hydro_outages).
         coalesce(
           (SELECT min(v.available) FROM raw.rte_unavailability_value v
            WHERE v.message_id = l.message_id AND v.start_date <= p_as_of AND v.end_date > p_as_of),
           (SELECT min(v.available) FROM raw.rte_unavailability_value v
            WHERE v.message_id = l.message_id AND v.end_date > p_as_of)),
         l.installed_capacity
  FROM latest l
  WHERE l.status = 'ACTIVE' AND l.end_date > p_as_of AND l.start_date IS NOT NULL
  ORDER BY l.end_date, l.unit_name
$$;

-- Centrales connues par REMIT au niveau de l'usine (PRODUCTION_UNIT, EIC absent de raw.rte_unit) : nom, type et
-- capacité du dernier message. Sert de capacité au site quand ses groupes RTE n'en ont pas (BAYET, CROIX DE METZ,
-- FECAMP...), et à lister une centrale sans groupe RTE.
CREATE OR REPLACE FUNCTION api.thermal_remit_plants()
RETURNS TABLE (eic text, name text, kind text, capacity real, publication timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (m.unit_eic) m.unit_eic, m.unit_name, api.thermal_kind(m.fuel_type), m.installed_capacity,
         m.publication
  FROM raw.rte_unavailability m
  WHERE api.thermal_kind(m.fuel_type) IS NOT NULL AND m.asset_type = 'PRODUCTION_UNIT'
    AND m.unit_eic IS NOT NULL AND NOT EXISTS (SELECT 1 FROM raw.rte_unit u WHERE u.eic = m.unit_eic)
  ORDER BY m.unit_eic, m.publication DESC
$$;

-- Production du parc thermique par filière (gaz, charbon, fioul, autres = biomasse), MW moyens, et prix day-ahead
-- FR (EUR/MWh). Le type RTE OTHER n'en fait pas partie : ce sont des batteries (CERNAY de -241 à +240 MW, SALEUX).
-- p_step = 'hour' : 93 jours au plus, raw.rte_generation ; 'day' : moyennes du jour de Paris depuis
-- agg.rte_unit_daily, bornes à minuit de Paris, 402 jours au plus.
CREATE OR REPLACE FUNCTION api.thermal_fleet(p_from timestamptz, p_to timestamptz, p_step text)
RETURNS TABLE ("time" timestamptz, gaz double precision, charbon double precision, fioul double precision,
               autres double precision, price double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH u AS (
    SELECT id, CASE production_type WHEN 'FOSSIL_GAS' THEN 'gaz' WHEN 'FOSSIL_HARD_COAL' THEN 'charbon'
                                    WHEN 'FOSSIL_OIL' THEN 'fioul' ELSE 'autres' END AS k
    FROM raw.rte_unit WHERE production_type IN ('FOSSIL_GAS', 'FOSSIL_HARD_COAL', 'FOSSIL_OIL', 'BIOMASS')
  ),
  gh AS (
    SELECT g.time AS t, u.k, sum(g.value)::float8 AS mw
    FROM raw.rte_generation g JOIN u ON u.id = g.unit_id
    WHERE p_step = 'hour' AND g.time >= p_from AND g.time < p_to AND p_to - p_from <= interval '93 days'
    GROUP BY 1, 2
  ),
  gd AS (
    SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris' AS t, u.k, sum(d.mw_avg)::float8 AS mw
    FROM agg.rte_unit_daily d JOIN u ON u.id = d.unit_id
    WHERE p_step = 'day' AND d.day >= (p_from AT TIME ZONE 'Europe/Paris')::date
      AND d.day < (p_to AT TIME ZONE 'Europe/Paris')::date AND p_to - p_from <= interval '402 days'
    GROUP BY 1, 2
  ),
  g AS (
    SELECT t, sum(mw) FILTER (WHERE k = 'gaz') AS gaz, sum(mw) FILTER (WHERE k = 'charbon') AS charbon,
           sum(mw) FILTER (WHERE k = 'fioul') AS fioul, sum(mw) FILTER (WHERE k = 'autres') AS autres
    FROM (SELECT * FROM gh UNION ALL SELECT * FROM gd) x
    GROUP BY 1
  ),
  ph AS (
    SELECT time_bucket('1 hour', q.time) AS t, avg(q.price)::float8 AS price
    FROM (
      SELECT DISTINCT ON (p.time) p.time, p.price
      FROM raw.day_ahead_price p JOIN raw.area a ON a.domain_id = p.domain_id AND a.area_type = 'bzn' AND a.code = 'FR'
      WHERE p_step = 'hour' AND p.time >= p_from AND p.time < p_to AND p_to - p_from <= interval '93 days'
      ORDER BY p.time, p.dur
    ) q
    GROUP BY 1
  ),
  pd AS (
    SELECT d.day::timestamp AT TIME ZONE 'Europe/Paris' AS t, d.avg AS price
    FROM agg.price_daily d JOIN raw.area a ON a.domain_id = d.domain_id AND a.area_type = 'bzn' AND a.code = 'FR'
    WHERE p_step = 'day' AND d.day >= (p_from AT TIME ZONE 'Europe/Paris')::date
      AND d.day < (p_to AT TIME ZONE 'Europe/Paris')::date AND p_to - p_from <= interval '402 days'
  ),
  p AS (SELECT * FROM ph UNION ALL SELECT * FROM pd)
  SELECT t, g.gaz, g.charbon, g.fioul, g.autres, p.price FROM g FULL JOIN p USING (t)
  ORDER BY 1
$$;

-- Production thermique France par jour de Paris, en GWh (agg.rte_unit_daily, somme des pas horaires), depuis 2015.
-- autres = biomasse (OTHER exclu, voir api.thermal_fleet).
CREATE OR REPLACE FUNCTION api.thermal_daily_fr()
RETURNS TABLE (day date, gaz double precision, charbon double precision, fioul double precision,
               autres double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT d.day,
         sum(d.mwh) FILTER (WHERE u.production_type = 'FOSSIL_GAS') / 1000,
         sum(d.mwh) FILTER (WHERE u.production_type = 'FOSSIL_HARD_COAL') / 1000,
         sum(d.mwh) FILTER (WHERE u.production_type = 'FOSSIL_OIL') / 1000,
         sum(d.mwh) FILTER (WHERE u.production_type = 'BIOMASS') / 1000
  FROM agg.rte_unit_daily d JOIN raw.rte_unit u ON u.id = d.unit_id
  WHERE d.day >= date '2015-01-01'
    AND u.production_type IN ('FOSSIL_GAS', 'FOSSIL_HARD_COAL', 'FOSSIL_OIL', 'BIOMASS')
  GROUP BY 1
  ORDER BY 1
$$;

RESET ROLE;
