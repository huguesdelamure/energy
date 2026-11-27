-- Disponibilité nucléaire agrégée par jour civil (Europe/Paris), d'après la dernière version de chaque message
-- REMIT à la date du calcul. Une version tardive peut réécrire le passé : le timer recalcule les 400 derniers
-- jours et l'annoncé ; un recalcul complet se fait avec since = 2015-01-01.
-- Idempotent. À exécuter en postgres.
SET ROLE energy;

CREATE TABLE IF NOT EXISTS agg.nuclear_avail_daily (
  day         date PRIMARY KEY,
  mw_avg      double precision,  -- moyenne pondérée par la durée
  mw_min      double precision,  -- plus bas instantané de la journée
  computed_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION agg.refresh_nuclear_avail_daily(since date, until date DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  stop date := coalesce(until, (now() AT TIME ZONE 'Europe/Paris')::date + 400);
  t0 timestamptz := since::timestamp AT TIME ZONE 'Europe/Paris';
  t1 timestamptz := stop::timestamp AT TIME ZONE 'Europe/Paris';
BEGIN
  DELETE FROM agg.nuclear_avail_daily WHERE day >= since AND day < stop;
  INSERT INTO agg.nuclear_avail_daily (day, mw_avg, mw_min)
  WITH s AS (
    SELECT t, coalesce(lead(t) OVER (ORDER BY t), t1) AS t2, available
    FROM raw.rte_availability_sum(now(), raw.rte_nuclear_eics(), t0, t1)
  ),
  d AS (
    SELECT g::date AS day, g::timestamp AT TIME ZONE 'Europe/Paris' AS ds,
           (g + interval '1 day')::timestamp AT TIME ZONE 'Europe/Paris' AS de
    FROM generate_series(since::timestamp, (stop - 1)::timestamp, interval '1 day') g
  )
  SELECT d.day,
         sum(s.available * extract(epoch FROM least(s.t2, d.de) - greatest(s.t, d.ds))) / extract(epoch FROM d.de - d.ds),
         min(s.available)
  FROM d JOIN s ON s.t < d.de AND s.t2 > d.ds
  GROUP BY d.day, d.ds, d.de;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

RESET ROLE;
SET ROLE energy;

-- Lecture par l'API : disponibilité et production moyennes par jour, sur une plage.
CREATE OR REPLACE FUNCTION api.nuclear_daily(d_from date, d_to date)
RETURNS TABLE (day date, available double precision, available_min double precision, production double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH p AS (
    SELECT g.day, sum(g.mw_avg) AS mw
    FROM agg.rte_unit_daily g JOIN raw.rte_unit u ON u.id = g.unit_id
    WHERE u.production_type = 'NUCLEAR' AND g.day >= d_from AND g.day < d_to
    GROUP BY g.day
  )
  SELECT coalesce(a.day, p.day), a.mw_avg, a.mw_min, p.mw
  FROM agg.nuclear_avail_daily a FULL JOIN p ON p.day = a.day
  WHERE coalesce(a.day, p.day) >= d_from AND coalesce(a.day, p.day) < d_to
  ORDER BY 1
$$;

RESET ROLE;
