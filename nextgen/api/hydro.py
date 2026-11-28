"""Endpoints de l'onglet Hydraulique : aménagements RTE, installations ODRÉ, STEP, production annuelle, REMIT,
remplissage des réservoirs (ENTSO-E A72), production hydraulique régionale (éCO2mix temps réel)."""
import re
from collections import Counter
from datetime import UTC, datetime, time, timedelta

import psycopg

from db import BadRequest, param_range, query
from nuclear import PARIS, _as_of
from units import COUNTRIES, _list

HOURS = (24, 72, 168)
MAX_COUNTRIES = 12


def site_of(name: str) -> str:
    """Aménagement d'un groupe : nom sans le numéro final ni « G<n> » (GRAND MAISON 12, BOLLENE G3,
    FR_MAREGES_G1 -> MAREGES)."""
    s = re.sub(r"^FR_", "", name or "")
    s = re.sub(r"[ _]+G?\d+$", "", s)
    return s.replace("_", " ").strip()


def _hours(params: dict) -> int:
    try:
        hours = int(params.get("hours", 24))
    except ValueError:
        raise BadRequest("hours : 24, 72 ou 168") from None
    if hours not in HOURS:
        raise BadRequest("hours : 24, 72 ou 168")
    return hours


def _remarks(text: str | None) -> str | None:
    # Même découpe que nuclear/outages : partie avant « -------- » (la suite répète en anglais), 400 caractères.
    return (text or "").split("--------")[0].strip()[:400] or None


def plants(params: dict):
    """Aménagements RTE (groupes regroupés par site) : capacité, production horaire sur les dernières heures
    publiées, indisponibilités REMIT en cours. STEP : production négative en pompage (convention RTE)."""
    hours = _hours(params)
    now = datetime.now(UTC)
    units = query("SELECT * FROM api.hydro_units()")
    last = query("SELECT api.hydro_last_hour() AS t")[0]["t"]
    t0 = last - timedelta(hours=hours - 1) if last else None
    gen: dict[str, dict] = {}
    if last:
        for r in query("SELECT * FROM api.hydro_generation_recent(%s, %s)", (t0, last + timedelta(hours=1))):
            if r["mw"] is not None:
                gen.setdefault(r["eic"], {})[r["time"]] = r["mw"]
    outages: dict[str, list] = {}
    for o in query("SELECT * FROM api.hydro_outages(%s)", (now,)):
        if o["start_date"] and o["start_date"] <= now:
            outages.setdefault(o["unit_eic"], []).append({
                "unit": o["unit_name"], "start": o["start_date"], "end": o["end_date"],
                "available": o["available"], "reason": o["reason"], "type": o["type"]})

    by_site: dict[str, list] = {}
    for u in units:
        by_site.setdefault(site_of(u["name"]), []).append(u)
    out = []
    for site, group in by_site.items():
        active = [u for u in group if not u["in_service_until"] or u["in_service_until"] > now]
        if not active:
            continue
        caps = [u["capacity"] for u in active if u["capacity"] is not None]
        # Type majoritaire en nombre de groupes, à égalité celui de plus forte capacité.
        counts = Counter(u["kind"] for u in active)
        kind = max(counts, key=lambda k: (counts[k], sum(u["capacity"] or 0 for u in active if u["kind"] == k)))
        series: dict[datetime, float] = {}
        for u in group:  # groupes retirés compris : leur production passée reste celle du site
            for t, v in gen.get(u["eic"], {}).items():
                series[t] = series.get(t, 0.0) + v
        # Groupes retirés compris aussi pour les indisponibilités (CHASTANG 1 a encore des messages actifs).
        outs = sorted((o for u in group for o in outages.get(u["eic"], [])), key=lambda o: o["end"])
        out.append({
            "site": site, "type": kind, "capacity": sum(caps) if caps else None,
            "published": any(u["rte_type"] for u in active),
            "units": [{"eic": u["eic"], "name": u["name"], "capacity": u["capacity"]} for u in active],
            "points": [[t, round(v, 1)] for t, v in sorted(series.items())],
            "last": round(series[last], 1) if last in series else None,
            "outages": outs,
        })
    # Usines connues seulement par REMIT (Malgovert…) dont le site n'a aucun groupe RTE : listées sans production.
    # Plusieurs usines REMIT d'un même site sont fusionnées ; un site qui a des groupes RTE garde les messages de
    # ses groupes (ceux de l'usine les doubleraient).
    remit_only: dict[str, dict] = {}
    for r in query("SELECT * FROM api.hydro_remit_plants()"):
        site = site_of(r["name"])
        if site in by_site:
            continue
        p = remit_only.get(site)
        if p is None:
            p = remit_only[site] = {"site": site, "type": r["kind"], "capacity": None, "published": False,
                                    "units": [], "points": [], "last": None, "outages": []}
            out.append(p)
        p["units"].append({"eic": r["eic"], "name": r["name"], "capacity": r["capacity"]})
        if r["capacity"] is not None:
            p["capacity"] = (p["capacity"] or 0) + r["capacity"]
        p["outages"] = sorted(p["outages"] + outages.get(r["eic"], []), key=lambda o: o["end"])
    out.sort(key=lambda p: (-(p["capacity"] or 0), p["site"]))
    return out, {"from": t0, "last": last, "hours": hours, "now": now, "source": "RTE Data, REMIT"}


def installations(params: dict):
    """Installations hydrauliques du registre ODRÉ de 50 MW et plus (dernier instantané), au centre de leur commune."""
    out = []
    for r in query("SELECT * FROM api.hydro_installations()"):
        # « G.MAIH-CENTRALE HYDRAULIQUE DE GRAND-MAISON » (lignes déjà regroupées par centrale) -> « GRAND-MAISON »
        m = re.fullmatch(r"[^-]*-CENTRALE HYDRAULIQUE (?:DES|DU|DE|D')\s*(.+?)(?:-\d+)?", r["name"] or "")
        out.append({
            "name": r["name"], "label": m.group(1) if m else r["name"], "commune": r["commune"],
            "departement": r["departement"], "lat": r["lat"], "lon": r["lon"], "technology": r["technology"],
            "mw": round(r["mw"], 1), "commissioning": r["commissioning"], "eic": r["eic"],
            "gwh_year": None if r["gwh_year"] is None else round(r["gwh_year"], 1),
        })
    return out, {"source": "ODRÉ, registre national des installations", "min_mw": 50}


def _paris_midnight(t: datetime, ceil: bool) -> datetime:
    local = t.astimezone(PARIS)
    d = local.date()
    if ceil and local.time() != time(0):
        d += timedelta(days=1)
    return datetime.combine(d, time(0), PARIS)


def step(params: dict):
    """STEP France (ENTSO-E A75) : turbinage, pompage et prix day-ahead FR ; horaire jusqu'à 92 jours, moyennes
    journalières au-delà (400 jours au plus). Avant le 19/12/2024, ENTSO-E ne publie qu'un sens par heure : une
    valeur absente compte 0."""
    t_from, t_to = param_range(params, 7, 400)
    if t_to - t_from <= timedelta(days=92):
        res = "hour"
    else:
        res = "day"
        t_from, t_to = _paris_midnight(t_from, False), _paris_midnight(t_to, True)
    rows = query("SELECT * FROM api.hydro_step(%s, %s, %s)", (t_from, t_to, res))

    def r1(v, n=1):
        return None if v is None else round(v, n)
    data = {
        "times": [r["time"] for r in rows],
        "gen": [r1(r["gen"]) for r in rows],
        "cons": [r1(r["cons"]) for r in rows],
        "price": [r1(r["price"], 2) for r in rows],
    }
    return data, {"step": res, "from": t_from, "to": t_to, "units": {"gen": "MW", "cons": "MW", "price": "EUR/MWh"},
                  "source": "ENTSO-E A75 (B10), A44"}


def yearly(params: dict):
    """Production hydraulique France cumulée par année civile, en GWh, par jour de l'année.
    years["2025"] = [[jour de l'année, fil, lac, step, total], ...] (cumuls depuis le 1er janvier) ; fil = fil de
    l'eau et éclusées, lac = réservoirs, step = turbinage des STEP (le pompage n'est pas déduit)."""
    years: dict[str, list] = {}
    cum: dict[int, list[float]] = {}
    for r in query("SELECT * FROM api.hydro_daily_fr()"):
        d = r["day"]
        c = cum.setdefault(d.year, [0.0, 0.0, 0.0])
        for i, k in enumerate(("fil", "lac", "step")):
            if r[k] is not None:
                c[i] += r[k]
        years.setdefault(str(d.year), []).append([d.timetuple().tm_yday, *(round(x, 1) for x in c), round(sum(c), 1)])
    return {"columns": ["doy", "fil", "lac", "step", "total"], "types": ["fil", "lac", "step", "total"],
            "years": years}, {"unit": "GWh", "source": "ENTSO-E A75 (B11, B12, B10)"}


def outages(params: dict):
    """Indisponibilités REMIT des groupes et usines hydrauliques en cours ou à venir (dernière version de chaque
    message, statut ACTIVE), triées par fin prévue. as_of : état connu à cette date (fin du jour UTC)."""
    as_of = _as_of(params) or datetime.now(UTC)
    out = [{
        "unit": r["unit_name"], "eic": r["unit_eic"], "site": site_of(r["unit_name"]), "asset": r["asset_type"],
        "kind": r["kind"], "identifier": r["identifier"], "version": r["version"], "type": r["type"],
        "publication": r["publication"], "start": r["start_date"], "end": r["end_date"],
        "ongoing": r["start_date"] is not None and r["start_date"] <= as_of, "available": r["available"], "capacity": r["capacity"],
        "reason": r["reason"], "remarks": _remarks(r["remarks"]),
    } for r in query("SELECT * FROM api.hydro_outages(%s)", (as_of,))]
    return out, {"as_of": as_of, "count": len(out), "source": "RTE Data, REMIT"}


def reservoirs(params: dict):
    """Remplissage hebdomadaire des réservoirs (ENTSO-E A72, MWh) : par pays, valeurs par année ISO
    (years["2024"] = [[semaine ISO, MWh], ...]), et par semaine [semaine, min, moyenne, max] sur les années
    complètes (52 semaines publiées ou plus). countries : codes pays (FR par défaut), 12 au plus."""
    codes = _list(params, "countries", COUNTRIES, upper=True) or ["FR"]
    if len(codes) > MAX_COUNTRIES:
        raise BadRequest(f"countries : {MAX_COUNTRIES} pays au plus")
    try:
        available = query("SELECT * FROM api.hydro_reservoir_countries()")
        rows = query("SELECT * FROM api.hydro_reservoirs(%s)", (codes,))
        collected = True
    except psycopg.errors.UndefinedFunction:  # 300_api_hydro.sql pas encore déployé
        available, rows, collected = [], [], False
    by: dict[str, dict[int, dict[int, float]]] = {}
    for r in rows:
        iy, wk, _ = r["time"].astimezone(UTC).date().isocalendar()  # semaine datée du lundi 00:00 UTC
        by.setdefault(r["country"], {}).setdefault(iy, {})[wk] = r["mwh"]
    series = {}
    for c in codes:
        years = by.get(c, {})
        complete = sorted(y for y, w in years.items() if len(w) >= 52)
        stats = []
        for wk in range(1, 54):
            vals = [years[y][wk] for y in complete if wk in years[y]]
            if vals:
                stats.append([wk, round(min(vals)), round(sum(vals) / len(vals)), round(max(vals))])
        series[c] = {
            "years": {str(y): [[wk, round(v)] for wk, v in sorted(w.items())] for y, w in sorted(years.items())},
            "complete_years": complete,
            "stats": stats,
        }
    return {"countries": [{"code": a["country"], "name": a["name"], "last": a["last"]} for a in available],
            "series": series}, {"unit": "MWh", "collected": collected, "source": "ENTSO-E A72"}


def regional(params: dict):
    """Production hydraulique d'une région (éCO2mix régional temps réel, pas de 15 minutes, MW) sur les dernières
    heures publiées, et liste des régions collectées. region : code INSEE (84 = Auvergne-Rhône-Alpes, défaut).
    hydraulique : total régional (pas de détail fil, lac, STEP dans le jeu régional) ; pompage : consommation des
    STEP, négative."""
    hours = _hours(params)
    code = params.get("region", "84")
    if not re.fullmatch(r"\d{2}", code):
        raise BadRequest("region : code INSEE à 2 chiffres (84 = Auvergne-Rhône-Alpes)")
    try:
        regions = query("SELECT * FROM api.eco2mix_regions()")
    except psycopg.errors.UndefinedFunction:  # 330_api_eco2mix.sql pas encore déployé
        return {"region": code, "name": None, "times": [], "hydraulique": [], "pompage": [], "regions": []}, \
            {"hours": hours, "collected": False, "source": "RTE éCO2mix régional temps réel (ODRÉ)"}
    known = {r["region_code"]: r for r in regions}
    if known and code not in known:
        raise BadRequest("region : " + ", ".join(sorted(known)))
    last = known[code]["last"] if code in known else None  # table encore vide : aucune donnée, pas d'erreur
    t0 = last - timedelta(hours=hours) + timedelta(minutes=15) if last else None
    rows = query("SELECT * FROM api.eco2mix_region_series(%s, %s, %s)",
                 (code, t0, last + timedelta(minutes=15))) if last else []
    data = {
        "region": code, "name": known[code]["region"] if code in known else None,
        "times": [r["time"] for r in rows],
        "hydraulique": [r["hydraulique"] for r in rows],
        "pompage": [r["pompage"] for r in rows],
        "regions": [{"code": r["region_code"], "name": r["region"], "first": r["first"], "last": r["last"]}
                    for r in regions],
    }
    return data, {"from": t0, "last": last, "hours": hours, "step": "15min", "unit": "MW", "collected": True,
                  "source": "RTE éCO2mix régional temps réel (ODRÉ)"}


ROUTES = {
    "hydro/plants": plants,
    "hydro/installations": installations,
    "hydro/step": step,
    "hydro/yearly": yearly,
    "hydro/outages": outages,
    "hydro/reservoirs": reservoirs,
    "hydro/regional": regional,
}
