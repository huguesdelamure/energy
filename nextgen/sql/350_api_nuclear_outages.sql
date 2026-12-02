-- Type estimé des arrêts de tranche programmés (REMIT ne le publie pas) : durée annoncée un an avant le début
-- (dernière version publiée au plus tard à J-365, sinon la première ; pour un arrêt à plus d'un an, la dernière).
-- Plus près de l'arrêt, EDF y ajoute ses prolongations.
-- Seuils : ASR (simple rechargement) 28 à 62 j, VP (visite partielle) 70 à 150 j, VD (visite décennale) dès 160 j, VC
-- (visite complète) pour l'EPR. Contrôle du 01/12/2026 : 55 arrêts dont une fiche ou une lettre de l'ASNR donne le type
-- (18 VD, 13 ASR, 24 VP) ont servi à choisir la règle, 55 justes ; 11 autres (EDF, titres ASNR, RTE), 11 justes.
-- Rang de la VD (VD3, VD4) : âge au premier couplage, une VD tombant entre 2 ans avant et 8 ans après chaque dizaine
-- (contrôle : de 39,0 ans pour la VD4 de Tricastin 1 à 44,0 ans pour celle de Saint-Laurent 1).
-- Pas une VD : moins de 120 j dans sa dernière version, ou moins de 8 ans après une autre (remplacements de générateurs
-- de vapeur de Flamanville 1 en 2022 et Flamanville 2 en 2025, Gravelines 6 en 2017).
-- Écartés : arrêts publiés moins de 180 jours avant (modulation, fortuits), réductions, moins de 28 j, SHUTDOWN.
-- Idempotent. À exécuter en postgres, après nextgen/sql/210_api_nuclear.sql.
SET ROLE energy;

-- Premier couplage au réseau de chaque tranche (Wikipédia, d'après la base PRIS de l'AIEA) : âge et rang des VD.
CREATE OR REPLACE FUNCTION api.nuclear_first_grid()
RETURNS TABLE (unit_name text, day date)
LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('BELLEVILLE 1', date '1987-10-14'), ('BELLEVILLE 2', date '1988-07-06'), ('BLAYAIS 1', date '1981-06-12'),
    ('BLAYAIS 2', date '1982-07-17'), ('BLAYAIS 3', date '1983-08-17'), ('BLAYAIS 4', date '1983-05-16'),
    ('BUGEY 2', date '1978-05-10'), ('BUGEY 3', date '1978-09-21'), ('BUGEY 4', date '1979-03-08'),
    ('BUGEY 5', date '1979-07-31'), ('CATTENOM 1', date '1986-11-13'), ('CATTENOM 2', date '1987-09-17'),
    ('CATTENOM 3', date '1990-07-06'), ('CATTENOM 4', date '1991-05-27'), ('CHINON 1', date '1982-11-30'),
    ('CHINON 2', date '1983-11-29'), ('CHINON 3', date '1986-10-20'), ('CHINON 4', date '1987-11-14'),
    ('CHOOZ 1', date '1996-08-30'), ('CHOOZ 2', date '1997-04-10'), ('CIVAUX 1', date '1997-12-24'),
    ('CIVAUX 2', date '1999-12-24'), ('CRUAS 1', date '1983-04-29'), ('CRUAS 2', date '1984-09-06'),
    ('CRUAS 3', date '1984-05-14'), ('CRUAS 4', date '1984-10-27'), ('DAMPIERRE 1', date '1980-03-23'),
    ('DAMPIERRE 2', date '1980-12-10'), ('DAMPIERRE 3', date '1981-01-30'), ('DAMPIERRE 4', date '1981-08-18'),
    ('FLAMANVILLE 1', date '1985-12-04'), ('FLAMANVILLE 2', date '1986-07-18'), ('GOLFECH 1', date '1990-06-07'),
    ('GOLFECH 2', date '1993-06-18'), ('GRAVELINES 1', date '1980-03-13'), ('GRAVELINES 2', date '1980-08-26'),
    ('GRAVELINES 3', date '1980-12-12'), ('GRAVELINES 4', date '1981-06-14'), ('GRAVELINES 5', date '1984-08-28'),
    ('GRAVELINES 6', date '1985-08-01'), ('NOGENT 1', date '1987-10-21'), ('NOGENT 2', date '1988-12-14'),
    ('PALUEL 1', date '1984-06-22'), ('PALUEL 2', date '1984-09-14'), ('PALUEL 3', date '1985-09-30'),
    ('PALUEL 4', date '1986-04-11'), ('PENLY 1', date '1990-05-04'), ('PENLY 2', date '1992-02-04'),
    ('ST ALBAN 1', date '1985-08-30'), ('ST ALBAN 2', date '1986-07-03'), ('ST LAURENT 1', date '1981-01-21'),
    ('ST LAURENT 2', date '1981-06-01'), ('TRICASTIN 1', date '1980-05-31'), ('TRICASTIN 2', date '1980-08-07'),
    ('TRICASTIN 3', date '1981-02-10'), ('TRICASTIN 4', date '1981-06-12'), ('FLAMANVILLE 3', date '2024-12-21'),
    ('FESSENHEIM 1', date '1977-04-06'), ('FESSENHEIM 2', date '1977-10-07')
$$;

CREATE OR REPLACE FUNCTION api.nuclear_outage_kinds(p_as_of timestamptz DEFAULT now())
RETURNS TABLE (identifier text, kind text, planned_days int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH m AS (
    SELECT r.identifier, r.message_id, r.unit_name, r.publication, r.version, r.start_date, r.end_date, r.reason, r.status
    FROM raw.rte_unavailability r
    WHERE r.unit_eic = ANY(raw.rte_nuclear_eics()) AND r.type = 'PLANNED' AND r.start_date IS NOT NULL
      AND r.end_date IS NOT NULL AND r.publication <= p_as_of
      -- Au moins une version de 28 j (nécessaire au résultat) : écarte la masse des messages courts.
      AND r.identifier IN (SELECT x.identifier FROM raw.rte_unavailability x WHERE x.fuel_type = 'NUCLEAR'
                           AND x.type = 'PLANNED' AND x.end_date - x.start_date >= interval '27 days 12 hours')
  ),
  l AS (
    SELECT DISTINCT ON (m.identifier) m.* FROM m ORDER BY m.identifier, m.publication DESC, m.version DESC
  ),
  f AS (SELECT m.identifier, min(m.publication) AS first_pub FROM m GROUP BY 1),
  p AS (
    SELECT DISTINCT ON (m.identifier) m.identifier,
           round(extract(epoch FROM m.end_date - m.start_date) / 86400)::int AS days
    FROM m JOIN l USING (identifier)
    ORDER BY m.identifier,
             (m.publication <= l.start_date - interval '365 days') DESC,
             CASE WHEN m.publication <= l.start_date - interval '365 days' THEN m.publication END DESC NULLS LAST,
             CASE WHEN m.publication <= l.start_date - interval '365 days' THEN m.version END DESC NULLS LAST,
             m.publication, m.version
  ),
  couplage AS (SELECT * FROM api.nuclear_first_grid()),
  k AS (
    SELECT l.identifier, l.unit_name, l.start_date, l.end_date,
           CASE WHEN p.days BETWEEN 28 AND 62 THEN 'ASR' WHEN p.days BETWEEN 70 AND 150 THEN 'VP'
                WHEN p.days >= 160 THEN CASE WHEN l.unit_name = 'FLAMANVILLE 3' THEN 'VC' ELSE 'VD' END END AS kind,
           p.days
    FROM l JOIN f USING (identifier) JOIN p USING (identifier)
    WHERE l.status IS DISTINCT FROM 'DISMISSED' AND l.reason IS DISTINCT FROM 'SHUTDOWN'
      AND f.first_pub <= l.start_date - interval '180 days' AND p.days >= 28
      AND (SELECT min(v.available) FROM raw.rte_unavailability_value v WHERE v.message_id = l.message_id) <= 0
  ),
  v AS (SELECT * FROM k WHERE kind = 'VD' AND end_date - start_date >= interval '120 days'),
  -- Seules les VD sans autre arrêt long dans les 8 ans d'avant en écartent un suivant.
  ref AS (SELECT * FROM v WHERE NOT EXISTS (SELECT FROM v o WHERE o.unit_name = v.unit_name
            AND o.start_date < v.start_date AND o.start_date > v.start_date - interval '8 years')),
  vd AS (SELECT v.identifier FROM v WHERE NOT EXISTS (SELECT FROM ref o WHERE o.unit_name = v.unit_name
           AND o.start_date < v.start_date AND o.start_date > v.start_date - interval '8 years'))
  SELECT k.identifier,
         CASE WHEN k.kind IS DISTINCT FROM 'VD' THEN k.kind
              WHEN vd.identifier IS NOT NULL
              THEN 'VD' || coalesce(floor((extract(epoch FROM k.start_date - c.day::timestamptz) / 31557600 + 2) / 10)::text, '')
         END,
         k.days
  FROM k LEFT JOIN vd USING (identifier) LEFT JOIN couplage c ON c.unit_name = k.unit_name
$$;

-- Arrêts programmés typés d'une tranche depuis 2015 : dates de la dernière version de chaque message.
CREATE OR REPLACE FUNCTION api.unit_visits(p_eic text)
RETURNS TABLE (identifier text, kind text, planned_days int, start_date timestamptz, end_date timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT DISTINCT ON (k.identifier) k.identifier, k.kind, k.planned_days, r.start_date, r.end_date
  FROM api.nuclear_outage_kinds() k JOIN raw.rte_unavailability r USING (identifier)
  WHERE r.unit_eic = p_eic AND k.kind IS NOT NULL
  ORDER BY k.identifier, r.publication DESC, r.version DESC
$$;

RESET ROLE;
