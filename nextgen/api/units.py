"""Endpoints Unités : production par unité (RTE et ENTSO-E), variations, courbes de facteur de charge."""
from datetime import UTC, datetime, timedelta

import psycopg

from db import BadRequest, param_range, query

PTYPES = {
    "biomass", "fossil_brown_coal_lignite", "fossil_coal_derived_gas", "fossil_gas", "fossil_hard_coal", "fossil_oil",
    "fossil_oil_shale", "fossil_peat", "geothermal", "hydro_pumped_storage", "hydro_run_of_river_and_poundage",
    "hydro_water_reservoir", "marine", "nuclear", "other", "other_renewable", "solar", "waste", "wind_offshore",
    "wind_onshore", "energy_storage",
}
COUNTRIES = {
    "AL", "AT", "BA", "BE", "BG", "CH", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GE", "GR", "HR", "HU", "IE",
    "IT", "LT", "LV", "MD", "ME", "MK", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "UA", "XK",
}
MAX_UNITS = 30  # au-delà, les courbes ne se lisent plus (l'original passe aussi en lecture par point à 30 séries)


def _list(params: dict, name: str, allowed: set[str] | None = None, upper: bool = False) -> list[str]:
    vals = [v.strip() for v in (params.get(name) or "").split(",") if v.strip()]
    if upper:
        vals = [v.upper() for v in vals]
    if allowed is not None and any(v not in allowed for v in vals):
        raise BadRequest(f"{name} : valeur inconnue")
    return vals


def _ptype(params: dict) -> str:
    p = params.get("type") or "nuclear"
    if p not in PTYPES:
        raise BadRequest("type : filière ENTSO-E attendue (nuclear, fossil_gas…)")
    return p


def _rte_units(ptype: str) -> tuple[dict[str, str] | None, bool]:
    """Unités RTE du type {nom: eic}. Sans api.rte_units (260 pas encore déployé), repli : unités du type ayant
    publié un message REMIT depuis trois ans (les fonctions Grafana rte.* ne filtrent pas le type)."""
    try:
        return {r["name"]: r["eic"] for r in query("SELECT * FROM api.rte_units(%s)", (ptype,))}, True
    except psycopg.errors.UndefinedFunction:
        now = datetime.now(UTC)
        rows = query("SELECT DISTINCT \"unit name\" AS name FROM rte.unavailabilities_per_production_type(%s, %s, %s)",
                     (ptype, now - timedelta(days=3 * 365), now + timedelta(days=365)))
        return {r["name"]: None for r in rows}, False


def rte_types(params: dict):
    return [r["__value"] for r in query("SELECT * FROM rte.production_types_with_units()")], {}


def _stats(vals: list[float]) -> dict:
    v = [x for x in vals if x is not None]
    if not v:
        return {"mean": None, "min": None, "max": None, "range": None, "last": None}
    return {"mean": sum(v) / len(v), "min": min(v), "max": max(v), "range": max(v) - min(v), "last": v[-1]}


def rte(params: dict):
    """Production horaire de chaque unité RTE d'un type (rte.generation_per_units_of_production_type), avec
    moyenne, min, max et étendue sur la période ; 31 jours au plus."""
    ptype = _ptype(params)
    t_from, t_to = param_range(params, 2, 92)
    names, exact = _rte_units(ptype)
    series: dict[str, list] = {}
    for r in query("SELECT * FROM rte.generation_per_units_of_production_type(%s, %s, %s)", (ptype, t_from, t_to)):
        if r["metric"] in names:
            series.setdefault(r["metric"], []).append([r["time"], r["value"]])
    units = [{"name": n, "eic": names[n], "points": pts, **_stats([p[1] for p in pts])} for n, pts in sorted(series.items())]
    return {"type": ptype, "units": units}, {"from": t_from, "to": t_to, "type_filter_exact": exact}


def rte_delta(params: dict):
    """Variation de production d'une heure à l'autre, par unité (rte.generation_per_units_delta) : par pas, les
    variations non nulles de chaque unité ; le total des hausses et des baisses."""
    ptype = _ptype(params)
    t_from, t_to = param_range(params, 2, 92)
    names, exact = _rte_units(ptype)
    steps: dict[datetime, list] = {}
    for r in query("SELECT * FROM rte.generation_per_units_delta(%s, %s, %s)", (t_from, t_to, ptype)):
        if r["metric"] in names and r["value"]:
            steps.setdefault(r["time"], []).append([r["metric"], r["value"]])
    out = [{"time": t, "up": sum(d for _, d in ds if d > 0), "down": sum(d for _, d in ds if d < 0), "units": ds}
           for t, ds in sorted(steps.items())]
    return {"type": ptype, "steps": out}, {"from": t_from, "to": t_to, "type_filter_exact": exact}


def entsoe_units(params: dict):
    """Unités ENTSO-E (A73) des pays et filières choisis (entsoe.units_of_contries_with_production_types)."""
    countries = _list(params, "countries", COUNTRIES, upper=True) or ["FR"]
    types = _list(params, "types", PTYPES) or ["nuclear"]
    rows = query("SELECT * FROM entsoe.units_of_contries_with_production_types(%s, %s)", (countries, types))
    return [{"eic": r["__value"], "label": r["__text"]} for r in rows], {"countries": countries, "types": types}


def _eics(params: dict) -> list[str]:
    eics = _list(params, "units")
    if not 1 <= len(eics) <= MAX_UNITS or any(len(e) != 16 for e in eics):
        raise BadRequest(f"units : 1 à {MAX_UNITS} codes EIC de 16 caractères")
    return eics


def entsoe(params: dict):
    """Production de chaque unité ENTSO-E (entsoe.generation_per_units, kW convertis en MW), pas publié ;
    92 jours au plus."""
    eics = _eics(params)
    t_from, t_to = param_range(params, 14, 92)
    series: dict[str, list] = {}
    for r in query("SELECT * FROM entsoe.generation_per_units(%s, %s, %s)", (eics, t_from, t_to)):
        series.setdefault(r["metric"], []).append([r["time"], None if r["value"] is None else round(r["value"] / 1000, 1)])
    units = [{"name": n, "points": pts, **_stats([p[1] for p in pts])} for n, pts in sorted(series.items())]
    return {"units": units}, {"from": t_from, "to": t_to}


def duration(params: dict):
    """Monotone et histogramme du facteur de charge de chaque unité, avec statistiques (dashboard « Units charge
    factor duration curve and distribution » : n = 800 points, 50 classes, facteur de charge plafonné à 1,2).

    La fonction Grafana entsoe.cum_histo_per_unit est appelée sans normalisation (MW bruts) : sa normalisation relit
    le maximum historique à chaque ligne (plus de 10 s par unité) et ce maximum est faussé par des valeurs à
    32767 MW. On divise ici par la capacité de référence d'api.entsoe_unit_capacity si elle existe, sinon par le
    maximum de la période.
    """
    eics = _eics(params)
    t_from, t_to = param_range(params, 90, 366)
    try:
        caps = {r["eic"]: r["capacity"] for r in query("SELECT * FROM api.entsoe_unit_capacity(%s)", (eics,))}
        cap_src = "référence"
    except psycopg.errors.UndefinedFunction:
        caps, cap_src = {}, "maximum de la période"
    labels = {r["__value"]: r["__text"] for r in query(
        "SELECT * FROM entsoe.units_of_contries_with_production_types(%s, %s)", (sorted(COUNTRIES), sorted(PTYPES)))
        if r["__value"] in eics}
    rows = query("SELECT * FROM entsoe.cum_histo_per_unit(%s, %s, %s, 800, 50, false, NULL)", (eics, t_from, t_to))
    by: dict[str, dict] = {}
    for r in rows:
        u = by.setdefault(r["eic_code"], {"cum": [], "histo": [], "stats": {}})
        if r["metric"] in ("cum", "histo"):
            u[r["metric"]].append([r["order"], r["share"]])
        else:
            u["stats"][r["metric"]] = r["share"]
    out = []
    for eic, u in by.items():
        st = u["stats"]
        cap = caps.get(eic) or (st.get("max_prod") or 0) / 1000 or None
        if not cap:
            continue
        cum = sorted([[o, v / cap] for o, v in u["cum"]])
        # Histogramme en MW -> en facteur de charge : abscisse / cap, densité x cap (aire constante).
        histo = sorted([[o / cap, d * cap] for o, d in u["histo"]])
        out.append({
            "eic": eic, "label": labels.get(eic, eic), "capacity": cap,
            "cum": [[round(o, 4), round(v, 4)] for o, v in cum],
            "histo": [[round(o, 4), round(d, 4)] for o, d in histo],
            "stats": {
                "mean_mw": (st.get("avg_prod") or 0) / 1000, "min_mw": (st.get("min_prod") or 0) / 1000,
                "max_mw": (st.get("max_prod") or 0) / 1000, "energy_gwh": (st.get("sum_prod") or 0) / 1e6,
                "mean_cf": (st.get("sum_share") or 0) / cap, "min_cf": (st.get("min_share") or 0) / cap,
                "max_cf": (st.get("max_share") or 0) / cap, "samples": int(st.get("cnt") or 0),
            },
        })
    out.sort(key=lambda u: u["label"])
    return out, {"from": t_from, "to": t_to, "capacity_source": cap_src}


ROUTES = {
    "units/rte/types": rte_types,
    "units/rte": rte,
    "units/rte/delta": rte_delta,
    "units/entsoe/list": entsoe_units,
    "units/entsoe": entsoe,
    "units/entsoe/duration": duration,
}
