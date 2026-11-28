-- Flux ENTSO-E agrégés par jour civil (Europe/Brussels, comme raw.flow_bucketed) pour les longues périodes de la
-- page Échanges : les fonctions Grafana relisent raw.flow et dépassent 15 s au-delà d'un an.
-- Mêmes sorties que entsoe.flow_graph_edges_eic / flow_net_interpolated (kW), pour des pas d'un jour ou plus.
-- Idempotent. À exécuter en postgres, puis rejouer 290_role_api.sql.
SET ROLE energy;

CREATE TABLE IF NOT EXISTS agg.flow_daily (
  day     date NOT NULL,
  kind    raw.flow_kind NOT NULL,
  from_id smallint NOT NULL,
  to_id   smallint NOT NULL,
  mw      double precision NOT NULL,  -- moyenne des pas publiés
  steps   int NOT NULL,
  PRIMARY KEY (kind, from_id, to_id, day)
);

CREATE OR REPLACE FUNCTION agg.refresh_flow_daily(since date, until date DEFAULT NULL) RETURNS bigint
LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  stop date := coalesce(until, (now() AT TIME ZONE 'Europe/Brussels')::date + 1);
BEGIN
  DELETE FROM agg.flow_daily WHERE day >= since AND day < stop;
  INSERT INTO agg.flow_daily (day, kind, from_id, to_id, mw, steps)
  SELECT (f.time AT TIME ZONE 'Europe/Brussels')::date, f.kind, f.from_id, f.to_id, avg(f.value), count(*)
  FROM raw.flow f
  WHERE f.time >= since::timestamp AT TIME ZONE 'Europe/Brussels' AND f.time < stop::timestamp AT TIME ZONE 'Europe/Brussels'
  GROUP BY 1, 2, 3, 4;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Équivalent de raw.flow_bucketed depuis l'agrégat (pas d'un jour ou plus).
CREATE OR REPLACE FUNCTION agg.flow_bucketed(p_area_type text, t_from timestamptz, t_to timestamptz,
  bucket interval, p_kind text)
RETURNS TABLE (bt timestamptz, from_id smallint, to_id smallint, mw double precision)
LANGUAGE sql STABLE AS $$
  SELECT time_bucket(bucket, f.day::timestamp AT TIME ZONE 'Europe/Brussels', 'Europe/Brussels'), f.from_id, f.to_id, avg(f.mw)
  FROM agg.flow_daily f
  JOIN raw.border b ON b.area_type = p_area_type AND b.from_id = f.from_id AND b.to_id = f.to_id
  WHERE f.kind = p_kind::raw.flow_kind
    AND f.day >= (t_from AT TIME ZONE 'Europe/Brussels')::date AND f.day < (t_to AT TIME ZONE 'Europe/Brussels')::date
  GROUP BY 1, 2, 3
$$;

-- Arêtes (kW), même règle que entsoe.flow_graph_edges_eic, sans l'arête nulle ajoutée pour l'ancien plugin.
CREATE OR REPLACE FUNCTION api.flow_edges_daily(area_type text, t_from timestamptz, t_to timestamptz,
  bucket interval, flow_type text, net_flow boolean)
RETURNS TABLE ("time" timestamptz, source text, target text, value double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH f AS (SELECT * FROM agg.flow_bucketed(area_type, t_from, t_to, bucket, flow_type)),
  e AS (
    SELECT f.bt, f.from_id, f.to_id, f.mw FROM f WHERE NOT net_flow
    UNION ALL
    SELECT a.bt,
           CASE WHEN a.mw - coalesce(b.mw, 0) >= 0 THEN a.from_id ELSE a.to_id END,
           CASE WHEN a.mw - coalesce(b.mw, 0) >= 0 THEN a.to_id ELSE a.from_id END,
           abs(a.mw - coalesce(b.mw, 0))
    FROM f a LEFT JOIN f b ON b.bt = a.bt AND b.from_id = a.to_id AND b.to_id = a.from_id
    WHERE net_flow AND a.from_id < a.to_id
  )
  SELECT e.bt, df.eic, dt.eic, e.mw * 1000
  FROM e JOIN raw.domain df ON df.id = e.from_id JOIN raw.domain dt ON dt.id = e.to_id
  WHERE e.mw > 0 AND t_to - t_from <= interval '7400 days'  -- 20 ans, en jours : un intervalle compte 360 j par an
  ORDER BY 1, 2, 3
$$;

-- Solde net par zone (kW), même règle que entsoe.flow_net_interpolated.
CREATE OR REPLACE FUNCTION api.flow_net_daily(area_type text, t_from timestamptz, t_to timestamptz,
  bucket interval, flow_type text)
RETURNS TABLE ("time" timestamptz, metric text, value double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  WITH f AS (SELECT * FROM agg.flow_bucketed(area_type, t_from, t_to, bucket, flow_type)),
  n AS (
    SELECT bt, from_id AS id, mw FROM f
    UNION ALL
    SELECT bt, to_id, -mw FROM f
  )
  SELECT n.bt, a.code, sum(n.mw) * 1000
  FROM n JOIN raw.area a ON a.domain_id = n.id AND a.area_type = flow_net_daily.area_type
  GROUP BY 1, 2 ORDER BY 1
$$;

RESET ROLE;
