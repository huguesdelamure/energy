"""Endpoints Prix (day-ahead ENTSO-E, EUR/MWh)."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from db import BadRequest, param_range, query

PARIS = ZoneInfo("Europe/Paris")
DEFAULT_ZONES = ["FR", "DE_LU", "BE", "ES", "IT-NORTH", "CH"]


def _zones(params: dict, default: list[str]) -> list[str]:
    raw = params.get("zones")
    zones = [z.strip() for z in raw.split(",") if z.strip()] if raw else default
    if not 1 <= len(zones) <= 8 or any(len(z) > 16 for z in zones):
        raise BadRequest("zones : 1 à 8 codes de zone séparés par des virgules")
    return zones


def zones(params: dict):
    return [{"code": r["code"], "name": r["name"], "last": r["last"]} for r in query("SELECT * FROM api.price_zones()")], {}


def day_ahead(params: dict):
    """Prix par zone : résolution publiée jusqu'à 32 jours, moyenne, min et max journaliers au-delà."""
    zs = _zones(params, DEFAULT_ZONES)
    t_from, t_to = param_range(params, 7, 20 * 366)
    out: dict[str, list] = {z: [] for z in zs}
    if t_to - t_from <= timedelta(days=32):
        for r in query("SELECT * FROM api.prices(%s, %s, %s)", (zs, t_from, t_to)):
            out[r["zone"]].append([r["time"], r["price"]])
        step = "native"
    else:
        d_from, d_to = t_from.astimezone(PARIS).date(), t_to.astimezone(PARIS).date()
        for r in query("SELECT * FROM api.prices_daily(%s, %s, %s)", (zs, d_from, d_to)):
            t = datetime.combine(r["day"], datetime.min.time(), PARIS)
            out[r["zone"]].append([t, _r(r["avg"]), _r(r["min"]), _r(r["max"])])
        step = "day"
    return {"step": step, "zones": out}, {"from": t_from, "to": t_to, "zones": zs}


def overview(params: dict):
    """Dernier jour publié de chaque zone (moyenne, min, max, heures négatives) et cumul des heures négatives de l'année,
    comparé à la même date de l'année précédente."""
    zrows = query("SELECT * FROM api.price_zones()")
    codes = [r["code"] for r in zrows]
    today = datetime.now(PARIS).date()
    y0 = date(today.year - 1, 1, 1)
    rows = query("SELECT * FROM api.prices_daily(%s, %s, %s)", (codes, y0, today + timedelta(days=3)))
    by_zone: dict[str, list] = {}
    for r in rows:
        by_zone.setdefault(r["zone"], []).append(r)
    out = []
    for z in zrows:
        rs = [r for r in by_zone.get(z["code"], []) if r["hours"] >= 23]
        if not rs:
            continue
        last = rs[-1]
        day = last["day"]
        ytd = sum(r["neg_hours"] or 0 for r in rs if r["day"].year == day.year)
        try:
            same = day.replace(year=day.year - 1)
        except ValueError:  # 29 février
            same = day.replace(year=day.year - 1, day=28)
        prev = sum(r["neg_hours"] or 0 for r in rs if r["day"].year == day.year - 1 and r["day"] <= same)
        last30 = [r["avg"] for r in rs if r["day"] > day - timedelta(days=30)]
        out.append({
            "zone": z["code"], "name": z["name"], "day": day,
            "avg": _r(last["avg"]), "min": _r(last["min"]), "max": _r(last["max"]),
            "neg_hours": last["neg_hours"] or 0, "neg_ytd": ytd, "neg_prev": prev,
            "avg_30d": _r(sum(last30) / len(last30)) if last30 else None,
        })
    return out, {}


def negative(params: dict):
    """Heures cumulées à prix négatif depuis le 1er janvier, une série par zone et par année, sur l'axe de l'année
    en cours (entsoe.cumulative_negative_day_ahead_prices, comme Grafana). cnt : inf_0 (< 0) ou inf_eq_0 (≤ 0)."""
    zs = _zones(params, ["FR"])
    this_year = datetime.now(PARIS).year
    try:
        years = [int(y) for y in params.get("years", "").split(",") if y.strip()] or list(range(2015, this_year + 1))
    except ValueError:
        raise BadRequest("years : années séparées par des virgules") from None
    if any(not 2015 <= y <= this_year for y in years) or len(zs) * len(years) > 40:
        raise BadRequest(f"years : de 2015 à {this_year}, 40 séries au plus")
    cnt = params.get("cnt", "inf_0")
    if cnt not in ("inf_0", "inf_eq_0"):
        raise BadRequest("cnt : inf_0 ou inf_eq_0")
    t0 = datetime(this_year, 1, 1, tzinfo=PARIS)
    series: dict[str, list] = {}
    for r in query("SELECT * FROM entsoe.cumulative_negative_day_ahead_prices(%s, %s, %s, %s, %s)",
                   (zs, years, cnt, t0, t0.replace(year=this_year + 1))):
        series.setdefault(r["metric"], []).append([r["time"].astimezone(PARIS).timetuple().tm_yday, round(r["value"], 2)])
    out = []
    for metric, pts in series.items():
        zone, _, year = metric.rpartition(" ")
        out.append({"zone": zone, "year": int(year), "points": pts})
    out.sort(key=lambda s: (zs.index(s["zone"]) if s["zone"] in zs else 99, s["year"]))
    return {"series": out}, {"zones": zs, "years": years, "cnt": cnt}


WIDE_MAX_DAYS = 366


def wide(params: dict):
    """Prix de toutes les zones sur une plage (entsoe.day_ahead_prices, la source des panneaux histogramme, carte de
    chaleur et carte de Grafana) : pas publié jusqu'à 62 jours, horaire au-delà ; 366 jours au plus."""
    t_from, t_to = param_range(params, 7, WIDE_MAX_DAYS)
    rows = query("SELECT * FROM entsoe.day_ahead_prices('EUR', %s, %s)", (t_from, t_to))
    codes = [k for k in (rows[0].keys() if rows else []) if k != "time"]
    zones = {c: [_r(r[c]) for r in rows] for c in codes}
    zones = {c: v for c, v in zones.items() if any(x is not None for x in v)}
    times = [r["time"] for r in rows]
    # Résolutions mélangées (avant le 30/09/2025, quelques zones publiaient déjà au quart d'heure, les autres à
    # l'heure) : la valeur horaire vaut pour chaque quart d'heure de son heure, sinon la zone paraît lacunaire.
    hour = [t.replace(minute=0, second=0, microsecond=0) for t in times]
    for v in zones.values():
        for i in range(1, len(v)):
            if v[i] is None and v[i - 1] is not None and hour[i] == hour[i - 1]:
                v[i] = v[i - 1]
    return {"times": times, "zones": zones}, {"from": t_from, "to": t_to}


PTYPES = {
    "biomass", "fossil_brown_coal_lignite", "fossil_coal_derived_gas", "fossil_gas", "fossil_hard_coal", "fossil_oil",
    "fossil_oil_shale", "fossil_peat", "geothermal", "hydro_pumped_storage", "hydro_run_of_river_and_poundage",
    "hydro_water_reservoir", "marine", "nuclear", "other_renewable", "solar", "waste", "wind_offshore", "wind_onshore",
}
DA_PTYPES = {"solar", "wind_offshore", "wind_onshore"}
BUCKETS = {"1 day", "1 week", "1 month", "1 year"}


def _list(params: dict, name: str, allowed: set, default: list[str]) -> list[str]:
    raw = params.get(name)
    vals = [v.strip() for v in raw.split(",") if v.strip()] if raw is not None else default
    if any(v not in allowed for v in vals):
        raise BadRequest(f"{name} : valeurs admises {', '.join(sorted(allowed))}")
    return vals


def capture(params: dict):
    """Prix capturé (moyenne du prix day-ahead pondérée par un profil) et taux de capture (rapport au prix base), par
    zone et par profil (entsoe.capture_price, comme Grafana). Profils : filières réalisées, base, demand, prévisions
    day-ahead éolien et solaire."""
    zs = _zones(params, ["ES"])
    ptypes = _list(params, "types", PTYPES, ["nuclear", "solar", "wind_onshore", "hydro_pumped_storage"])
    others = _list(params, "others", {"base", "demand"}, [])
    da = _list(params, "da", DA_PTYPES, [])
    bucket = params.get("bucket", "1 week")
    if bucket not in BUCKETS:
        raise BadRequest("bucket : 1 day, 1 week, 1 month ou 1 year")
    t_from, t_to = param_range(params, 60, 20 * 366)
    # Les enums passent en littéraux de tableau non typés : energy_api ne voit pas le schéma du type.
    arr = lambda xs: "{" + ",".join(xs) + "}"  # noqa: E731
    series: dict[str, list] = {}
    for r in query("SELECT * FROM entsoe.capture_price(%s, %s, %s, %s, %s, %s, %s)",
                   (zs, arr(ptypes), others, arr(da), t_from, t_to, bucket)):
        series.setdefault(r["metric"], []).append([r["time"], _r(r["price"]), None if r["rate"] is None else round(r["rate"], 4)])
    out = []
    for metric, pts in series.items():
        zone, _, profile = metric.partition(" ")
        out.append({"zone": zone, "profile": profile, "points": pts})
    return {"series": out}, {"from": t_from, "to": t_to, "zones": zs, "types": ptypes, "others": others, "da": da,
                             "bucket": bucket}


def _r(v):
    return None if v is None else round(v, 2)


ROUTES = {
    "prices/zones": zones,
    "prices/day-ahead": day_ahead,
    "prices/overview": overview,
    "prices/negative": negative,
    "prices/wide": wide,
    "prices/capture": capture,
}
