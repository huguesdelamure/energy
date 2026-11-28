"""Endpoints Échanges : flux physiques et échanges commerciaux entre zones (ENTSO-E), via les fonctions du dashboard
Grafana « Interconnect physical flow and commercial exchange » (entsoe.flow_*), converties de kW en MW."""
from datetime import timedelta

from db import BadRequest, param_range, query

AREA_TYPES = {"cty", "bzn", "cta"}
FLOW_TYPES = {"physical", "commercial", "commercial_day_ahead"}
# Pas proposés par Grafana, et nombre maximal de pas renvoyés (borne la taille des réponses).
BUCKETS = {"15m": 900, "1h": 3600, "6h": 21600, "12h": 43200, "24h": 86400, "1 week": 604800,
           "1 month": 2629800, "1 year": 31557600}
MAX_STEPS = 2000
MAX_GRAPH_STEPS = 800  # une centaine d'arêtes par pas
DAILY = 86400  # à partir d'un pas d'un jour : agrégat agg.flow_daily (api.flow_*_daily), mêmes règles, sans limite d'un an


def _daily(bucket: str) -> bool:
    return BUCKETS[bucket] >= DAILY


def _params(params: dict):
    area = params.get("area", "bzn")
    kind = params.get("flow", "physical")
    bucket = params.get("bucket", "1h")
    if area not in AREA_TYPES:
        raise BadRequest("area : cty, bzn ou cta")
    if kind not in FLOW_TYPES:
        raise BadRequest("flow : physical, commercial ou commercial_day_ahead")
    if bucket not in BUCKETS:
        raise BadRequest(f"bucket : {', '.join(BUCKETS)}")
    t_from, t_to = param_range(params, 7, 20 * 366)
    if (t_to - t_from) / timedelta(seconds=BUCKETS[bucket]) > MAX_STEPS:
        raise BadRequest(f"plus de {MAX_STEPS} pas : élargir le pas ou réduire la période")
    return area, kind, bucket, t_from, t_to


def net(params: dict):
    """Solde par zone et par pas (MW) : positif = export net, négatif = import net."""
    area, kind, bucket, t_from, t_to = _params(params)
    times: list = []
    idx: dict = {}
    series: dict[str, dict] = {}
    fn = "api.flow_net_daily" if _daily(bucket) else "entsoe.flow_net_interpolated"
    for r in query(f"SELECT * FROM {fn}(%s, %s, %s, %s::interval, %s)", (area, t_from, t_to, bucket, kind)):
        if r["time"] not in idx:
            idx[r["time"]] = len(times)
            times.append(r["time"])
        series.setdefault(r["metric"], {})[idx[r["time"]]] = round(r["value"] / 1000, 1)
    zones = {z: [v.get(i) for i in range(len(times))] for z, v in sorted(series.items())}
    return {"times": times, "zones": zones}, {"area": area, "flow": kind, "bucket": bucket, "from": t_from, "to": t_to}


def _net(rows) -> list[dict]:
    """Un arc par frontière et par pas, dans le sens du solde (a vers b si a->b - b->a >= 0), comme Grafana."""
    flow: dict = {}
    for r in rows:
        if r["value"]:
            flow[(r["time"], r["source"], r["target"])] = r["value"]
    out = []
    for (t, a, b), v in flow.items():
        back = flow.get((t, b, a))
        if back is not None and (a, b) > (b, a):
            continue  # paire déjà traitée depuis l'autre sens
        d = v - (back or 0)
        out.append({"time": t, "source": a if d >= 0 else b, "target": b if d >= 0 else a, "value": abs(d)})
    out.sort(key=lambda r: (r["time"], r["source"], r["target"]))
    return out


def graph(params: dict):
    """Nœuds (zones) et arêtes orientées (MW) par pas. net=true : un arc par frontière, dans le sens du solde."""
    area, kind, bucket, t_from, t_to = _params(params)
    if (t_to - t_from) / timedelta(seconds=BUCKETS[bucket]) > MAX_GRAPH_STEPS:
        raise BadRequest(f"carte : plus de {MAX_GRAPH_STEPS} pas, élargir le pas ou réduire la période")
    net_flow = params.get("net", "false")
    if net_flow not in ("true", "false"):
        raise BadRequest("net : true ou false")
    nodes = {r["code"]: r["id"] for r in query("SELECT * FROM entsoe.area_map_code_eic(%s)", (area,))}  # EIC -> code
    times: list = []
    idx: dict = {}
    edges: list = []
    # Arêtes orientées, solde calculé ici : en mode net, les fonctions SQL partent du seul sens from_id < to_id et
    # perdent les frontières publiées uniquement dans l'autre sens (fréquent en commercial day-ahead).
    if _daily(bucket):
        rows = query("SELECT * FROM api.flow_edges_daily(%s, %s, %s, %s::interval, %s, false)",
                     (area, t_from, t_to, bucket, kind))
    else:
        rows = query("SELECT * FROM entsoe.flow_graph_edges_eic(%s, %s, %s, %s::interval, %s, 'false')",
                     (area, t_from, t_to, bucket, kind))
    if net_flow == "true":
        rows = _net(rows)
    for r in rows:
        if not r["value"]:
            continue  # arête nulle ajoutée pour le plugin deck.gl de Grafana
        if r["time"] not in idx:
            idx[r["time"]] = len(times)
            times.append(r["time"])
        edges.append([idx[r["time"]], nodes.get(r["source"], r["source"]), nodes.get(r["target"], r["target"]),
                      round(r["value"] / 1000, 1)])
    # Zones sans flux sur la période (anciennes zones comme DE_AT_LU) : écartées de la carte.
    active = {e[1] for e in edges} | {e[2] for e in edges}
    return {"times": times, "nodes": sorted(c for c in nodes.values() if c in active), "edges": edges}, {
        "area": area, "flow": kind, "bucket": bucket, "net": net_flow, "from": t_from, "to": t_to}


ROUTES = {
    "flows/net": net,
    "flows/graph": graph,
}
