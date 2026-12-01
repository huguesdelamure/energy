-- Type estimé des arrêts de tranche programmés (REMIT ne le publie pas) : durée annoncée un an avant le début
-- (dernière version publiée au plus tard à J-365, sinon la première ; pour un arrêt à plus d'un an, la dernière).
-- Plus près de l'arrêt, EDF y ajoute ses prolongations.
-- Seuils : ASR (simple rechargement) 28 à 62 j, VP (visite partielle) 70 à 150 j, VD (visite décennale) dès 160 j, VC
-- (visite complète) pour l'EPR. Contrôle du 01/12/2026 : 55 arrêts dont une fiche ou une lettre de l'ASNR donne le type
-- (18 VD, 13 ASR, 24 VP) ont servi à choisir la règle, 55 justes ; 11 autres (EDF, titres ASNR, RTE), 11 justes.
-- Écartés : arrêts publiés moins de 180 jours avant (modulation, fortuits), réductions, moins de 28 j, SHUTDOWN.
-- Idempotent. À exécuter en postgres, après nextgen/sql/210_api_nuclear.sql.
SET ROLE energy;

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
  )
  SELECT l.identifier,
         CASE WHEN p.days BETWEEN 28 AND 62 THEN 'ASR' WHEN p.days BETWEEN 70 AND 150 THEN 'VP'
              WHEN p.days >= 160 THEN CASE WHEN l.unit_name = 'FLAMANVILLE 3' THEN 'VC' ELSE 'VD' END END,
         p.days
  FROM l JOIN f USING (identifier) JOIN p USING (identifier)
  WHERE l.status IS DISTINCT FROM 'DISMISSED' AND l.reason IS DISTINCT FROM 'SHUTDOWN'
    AND f.first_pub <= l.start_date - interval '180 days' AND p.days >= 28
    AND (SELECT min(v.available) FROM raw.rte_unavailability_value v WHERE v.message_id = l.message_id) <= 0
$$;

RESET ROLE;
