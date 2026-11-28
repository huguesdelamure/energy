-- Fonctions api.* sur éCO2mix régional temps réel (raw.eco2mix_region, pas de 15 minutes, MW) : régions
-- collectées, série d'une région, dernière valeur d'un champ par région.
-- Paramètres préfixés p_ : la table a des colonnes region_code, region, time.
-- Idempotent. À exécuter en postgres, après sql/032_raw_eco2mix_regional.sql (la table doit exister).
SET ROLE energy;

-- Régions collectées : nom le plus récent, premier et dernier pas publiés (consommation renseignée).
CREATE OR REPLACE FUNCTION api.eco2mix_regions()
RETURNS TABLE (region_code text, region text, first timestamptz, last timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.region_code, (array_agg(r.region ORDER BY r.time DESC))[1], min(r.time),
         max(r.time) FILTER (WHERE r.consommation IS NOT NULL)
  FROM raw.eco2mix_region r
  GROUP BY 1
  ORDER BY 1
$$;

-- Série d'une région sur [p_from, p_to), 8 jours au plus.
CREATE OR REPLACE FUNCTION api.eco2mix_region_series(p_code text, p_from timestamptz, p_to timestamptz)
RETURNS TABLE ("time" timestamptz, consommation real, thermique real, nucleaire real, eolien real, solaire real,
               hydraulique real, pompage real, bioenergies real, ech_physiques real, stockage_batterie real,
               destockage_batterie real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT r.time, r.consommation, r.thermique, r.nucleaire, r.eolien, r.solaire, r.hydraulique, r.pompage,
         r.bioenergies, r.ech_physiques, r.stockage_batterie, r.destockage_batterie
  FROM raw.eco2mix_region r
  WHERE r.region_code = p_code AND r.time >= p_from AND r.time < p_to AND p_to - p_from <= interval '8 days'
  ORDER BY 1
$$;

-- Dernière valeur renseignée d'un champ par région, sur les 7 derniers jours. Champ inconnu : aucune ligne.
CREATE OR REPLACE FUNCTION api.eco2mix_latest(p_field text)
RETURNS TABLE (region_code text, region text, "time" timestamptz, mw real)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (x.region_code) x.region_code, x.region, x.time, x.v
  FROM (
    SELECT r.region_code, r.region, r.time,
           CASE p_field WHEN 'consommation' THEN r.consommation WHEN 'thermique' THEN r.thermique
             WHEN 'nucleaire' THEN r.nucleaire WHEN 'eolien' THEN r.eolien WHEN 'solaire' THEN r.solaire
             WHEN 'hydraulique' THEN r.hydraulique WHEN 'pompage' THEN r.pompage WHEN 'bioenergies' THEN r.bioenergies
             WHEN 'ech_physiques' THEN r.ech_physiques WHEN 'stockage_batterie' THEN r.stockage_batterie
             WHEN 'destockage_batterie' THEN r.destockage_batterie END AS v
    FROM raw.eco2mix_region r
    WHERE r.time > now() - interval '7 days'
  ) x
  WHERE x.v IS NOT NULL
  ORDER BY x.region_code, x.time DESC
$$;

RESET ROLE;
