"""Endpoints de l'onglet Thermique : centrales RTE hors nucléaire et hydraulique, indisponibilités REMIT,
production du parc face au prix day-ahead, production annuelle."""
import re
from collections import Counter
from datetime import UTC, datetime, timedelta

from db import param_range, query
from hydro import _hours, _paris_midnight, _remarks
from nuclear import _as_of

KINDS = ("gaz", "charbon", "fioul", "biomasse", "autre", "stockage", "eolien_mer", "solaire")
PLANT_KINDS = ("gaz", "charbon", "fioul", "biomasse", "autre", "stockage")  # thermal/plants ; le reste : offshore.py
THERMAL = ("gaz", "charbon", "fioul", "biomasse")  # filières de thermal/outages
# Groupes sans type RTE (jamais de production publiée) : gardés si REMIT en parle encore depuis moins de 3 ans.
UNTYPED_ALIVE = timedelta(days=3 * 365)

# Noms que la règle générale ne rapproche pas : groupes RTE et centrales REMIT d'un même site.
ALIASES = {
    "CPCU-StOuen-GP": "CPCU SAINT-OUEN", "FR_CPCUSO_GP": "CPCU SAINT-OUEN",
    "CPCU-CogeVitryéGP": "CPCU VITRY", "FR_CPCUCOGEVI_GP": "CPCU VITRY",
    "AMFARD14": "COGENERATION NORMANDIE (AMFARD)", "AMFARD15": "COGENERATION NORMANDIE (AMFARD)",
}
_PREFIX = re.compile(r"^(?:A\d+|ADP \w+) DE (?:LA )?")  # tranches d'un parc en mer : « A1 DE », « ADP 01 DE LA »
_SUFFIX = re.compile(r"[ _-]+(?:T[GV]\d+|PL\d+|TRAIN \d+|CCG|POINTE|G?\d+)$", re.IGNORECASE)


def site_of(name: str) -> str:
    """Site d'un groupe ou d'une centrale REMIT : alias, sinon nom sans préfixe de tranche de parc en mer
    (« ADP 01 DE LA FERME EOLIENNE DE VENT-DES-ILES » -> « FERME EOLIENNE DE VENT-DES-ILES ») ni suffixe de groupe :
    numéro (« CORDEMAIS 4 », « MARTIGUES PONTEAU 5 », « DOPPLER CHEVIRE G1 »), turbine (« DK6-TG1 », « DK6-TV2 »),
    « PL1 », « TRAIN 14 », « CCG », « pointe » (« SPEM CCG » et « SPEM pointe » -> SPEM) ; « _ » lu comme espace."""
    name = name or ""
    if name in ALIASES:
        return ALIASES[name]
    return _SUFFIX.sub("", _PREFIX.sub("", name)).replace("_", " ").strip()


def sites(params: dict, kinds: tuple):
    """Centrales RTE des types `kinds` regroupées par site (voir site_of) : type, capacité, production horaire des dernières heures
    publiées (somme des groupes), indisponibilités REMIT en cours. Tri : type (ordre KINDS) puis capacité
    décroissante. Capacité : somme des groupes en service, ou, si l'un d'eux n'en a pas, la plus grande de cette
    somme et de celle des centrales REMIT du site."""
    hours = _hours(params)
    now = datetime.now(UTC)
    units = query("SELECT * FROM api.thermal_units()")
    last = query("SELECT api.thermal_last_hour() AS t")[0]["t"]
    t0 = last - timedelta(hours=hours - 1) if last else None
    gen: dict[str, dict] = {}
    if last:
        for r in query("SELECT * FROM api.thermal_generation_recent(%s, %s)", (t0, last + timedelta(hours=1))):
            if r["mw"] is not None:
                gen.setdefault(r["eic"], {})[r["time"]] = r["mw"]
    remit_plants = query("SELECT * FROM api.thermal_remit_plants()")

    # REMIT : un message de groupe suit le site du groupe (par EIC), un message de centrale le site de son nom.
    eic_site = {u["eic"]: site_of(u["name"]) for u in units}
    outages: dict[str, list] = {}
    for o in query("SELECT * FROM api.thermal_outages(%s)", (now,)):
        if o["start_date"] and o["start_date"] <= now:
            outages.setdefault(eic_site.get(o["unit_eic"]) or site_of(o["unit_name"]), []).append({
                "unit": o["unit_name"], "kind": o["kind"], "start": o["start_date"], "end": o["end_date"],
                "available": o["available"], "reason": o["reason"], "type": o["type"]})
    remit_cap: dict[str, float] = {}
    for r in remit_plants:
        if r["capacity"] is not None:
            s = site_of(r["name"])
            remit_cap[s] = remit_cap.get(s, 0.0) + r["capacity"]

    def alive(u):
        if u["rte_type"]:
            return not u["in_service_until"] or u["in_service_until"] > now
        return u["last_remit"] is not None and u["last_remit"] > now - UNTYPED_ALIVE

    by_site: dict[str, list] = {}
    for u in units:
        by_site.setdefault(site_of(u["name"]), []).append(u)
    out = []
    for site, group in by_site.items():
        active = [u for u in group if alive(u)]
        if not active:
            continue
        caps = [u["capacity"] for u in active if u["capacity"] is not None]
        capacity = sum(caps) if caps else None
        if len(caps) < len(active) and site in remit_cap:
            capacity = max(capacity or 0.0, remit_cap[site])
        counts = Counter(u["kind"] for u in active)
        kind = max(counts, key=lambda k: (counts[k], sum(u["capacity"] or 0 for u in active if u["kind"] == k)))
        series: dict[datetime, float] = {}
        for u in group:
            for t, v in gen.get(u["eic"], {}).items():
                series[t] = series.get(t, 0.0) + v
        out.append({
            "site": site, "type": kind, "capacity": capacity,
            "published": any(u["rte_type"] for u in active),
            "units": [{"eic": u["eic"], "name": u["name"], "type": u["kind"], "capacity": u["capacity"]}
                      for u in active],
            "points": [[t, round(v, 1)] for t, v in sorted(series.items())],
            "last": round(series[last], 1) if last in series else None,
            "outages": sorted(outages.get(site, []), key=lambda o: o["end"]),
        })
    # Centrales connues seulement par REMIT dont le site n'a aucun groupe RTE : listées sans production, si un
    # message des 3 dernières années en parle.
    # Plusieurs centrales REMIT d'un même site (SPEM CCG et SPEM pointe) sont fusionnées.
    remit_only: dict[str, dict] = {}
    for r in remit_plants:
        site = site_of(r["name"])
        if site in by_site or r["publication"] <= now - UNTYPED_ALIVE:
            continue
        p = remit_only.get(site)
        if p is None:
            p = remit_only[site] = {"site": site, "type": r["kind"], "capacity": None, "published": False,
                                    "units": [], "points": [], "last": None,
                                    "outages": sorted(outages.get(site, []), key=lambda o: o["end"])}
            out.append(p)
        p["units"].append({"eic": r["eic"], "name": r["name"], "type": r["kind"], "capacity": r["capacity"]})
        if r["capacity"] is not None:
            p["capacity"] = (p["capacity"] or 0) + r["capacity"]
    out = [p for p in out if p["type"] in kinds]
    out.sort(key=lambda p: (KINDS.index(p["type"]), -(p["capacity"] or 0), p["site"]))
    return out, {"from": t0, "last": last, "hours": hours, "now": now, "types": list(kinds),
                 "source": "RTE Data, REMIT"}


def plants(params: dict):
    return sites(params, PLANT_KINDS)


def outage_rows(params: dict, kinds: tuple):
    """Indisponibilités REMIT des groupes et centrales des types `kinds` en cours ou à
    venir : dernière version de chaque message, statut ACTIVE, triées par fin prévue. as_of : état connu à cette
    date (fin du jour UTC)."""
    as_of = _as_of(params) or datetime.now(UTC)
    out = [{
        "unit": r["unit_name"], "eic": r["unit_eic"], "site": site_of(r["unit_name"]), "asset": r["asset_type"],
        "kind": r["kind"], "identifier": r["identifier"], "version": r["version"], "type": r["type"],
        "publication": r["publication"], "start": r["start_date"], "end": r["end_date"],
        "ongoing": r["start_date"] is not None and r["start_date"] <= as_of, "available": r["available"], "capacity": r["capacity"],
        "reason": r["reason"], "remarks": _remarks(r["remarks"]),
    } for r in query("SELECT * FROM api.thermal_outages(%s)", (as_of,)) if r["kind"] in kinds]
    return out, {"as_of": as_of, "count": len(out), "types": list(kinds), "source": "RTE Data, REMIT"}


def outages(params: dict):
    return outage_rows(params, THERMAL)


def fleet(params: dict):
    """Production du parc thermique RTE par filière (MW moyens ; autres = biomasse, le type RTE OTHER regroupant
    des batteries) et prix day-ahead FR ; horaire jusqu'à 92 jours, moyennes journalières (jour de Paris) au-delà,
    400 jours au plus."""
    t_from, t_to = param_range(params, 7, 400)
    if t_to - t_from <= timedelta(days=92):
        res = "hour"
    else:
        res = "day"
        t_from, t_to = _paris_midnight(t_from, False), _paris_midnight(t_to, True)
    rows = query("SELECT * FROM api.thermal_fleet(%s, %s, %s)", (t_from, t_to, res))

    def r1(v, n=1):
        return None if v is None else round(v, n)
    data = {
        "times": [r["time"] for r in rows],
        "series": {k: [r1(r[k]) for r in rows] for k in ("gaz", "charbon", "fioul", "autres")},
        "price": [r1(r["price"], 2) for r in rows],
    }
    return data, {"step": res, "from": t_from, "to": t_to, "units": {"series": "MW", "price": "EUR/MWh"},
                  "source": "RTE Data (production par groupe), ENTSO-E A44"}


def yearly(params: dict):
    """Production thermique France cumulée par année civile, en GWh, par jour de l'année.
    years["2025"] = [[jour de l'année, gaz, charbon, fioul, autres, total], ...] (cumuls depuis le 1er janvier) ;
    autres = biomasse ; groupes RTE de 100 MW et plus seulement (la cogénération diffuse n'y est pas)."""
    years: dict[str, list] = {}
    cum: dict[int, list[float]] = {}
    keys = ("gaz", "charbon", "fioul", "autres")
    for r in query("SELECT * FROM api.thermal_daily_fr()"):
        d = r["day"]
        c = cum.setdefault(d.year, [0.0] * len(keys))
        for i, k in enumerate(keys):
            if r[k] is not None:
                c[i] += r[k]
        years.setdefault(str(d.year), []).append([d.timetuple().tm_yday, *(round(x, 1) for x in c), round(sum(c), 1)])
    return {"columns": ["doy", *keys, "total"], "types": [*keys, "total"], "years": years}, \
        {"unit": "GWh", "source": "RTE Data (production par groupe)"}


ROUTES = {
    "thermal/plants": plants,
    "thermal/outages": outages,
    "thermal/fleet": fleet,
    "thermal/yearly": yearly,
}
