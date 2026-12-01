"""Endpoints de l'onglet Éolien en mer (parcs RTE, production, cumul, facteur de charge mensuel, REMIT) et du parc
solaire suivi par RTE (onglet Éolien et solaire)."""
from datetime import timedelta

from db import param_range, query
from hydro import _paris_midnight
from thermal import outage_rows, site_of, sites


def _plants(params: dict, kind: str):
    """Parcs du type : production horaire récente (thermal.sites), capacité RTE ou, à défaut, ODRÉ, commune."""
    out, meta = sites(params, (kind,))
    ref = {u["eic"]: u for u in query("SELECT * FROM api.offshore_units()")}
    for p in out:
        for u in p["units"]:
            if (r := ref.get(u["eic"])) is not None:
                u.update(capacity=r["capacity"], capacity_source=r["capacity_source"],
                         commissioning=r["commissioning"])
                for k in ("commune", "departement"):  # absents d'un groupe hors registre
                    p[k] = p.get(k) or r[k]
        caps = [u["capacity"] for u in p["units"] if u["capacity"] is not None]
        p["capacity"] = sum(caps) if len(caps) == len(p["units"]) else None
    out.sort(key=lambda p: (-(p["capacity"] or 0), p["site"]))
    return out, meta | {"types": [kind], "source": "RTE Data, REMIT, ODRÉ"}


def plants(params: dict):
    return _plants(params, "eolien_mer")


def solar(params: dict):
    return _plants(params, "solaire")


def _units() -> dict:
    return {u["eic"]: u for u in query("SELECT * FROM api.offshore_units()") if u["kind"] == "eolien_mer"}


def production(params: dict):
    """Production par parc (MW moyens, somme des groupes) : horaire jusqu'à 92 jours, journalière au-delà (400 au
    plus). Un pas où un groupe manque est la somme des autres ; sans aucun groupe, null."""
    t_from, t_to = param_range(params, 7, 400)
    if t_to - t_from <= timedelta(days=92):
        res = "hour"
    else:
        res = "day"
        t_from, t_to = _paris_midnight(t_from, False), _paris_midnight(t_to, True)
    units = _units()
    by: dict[str, dict] = {}
    for r in query("SELECT * FROM api.offshore_production(%s, %s, %s)", (t_from, t_to, res)):
        if r["eic"] in units:
            s = by.setdefault(site_of(units[r["eic"]]["name"]), {})
            s[r["time"]] = s.get(r["time"], 0.0) + r["mw"]
    times = sorted({t for s in by.values() for t in s})
    # Publication en cours : une dernière heure où un parc manque encore ferait plonger l'empilement.
    recent = [max(s) for s in by.values() if times and max(s) > times[-1] - timedelta(days=2)]
    if recent:
        times = [t for t in times if t <= min(recent)]
    return {"times": times, "series": {k: [None if t not in s else round(s[t], 1) for t in times]
                                       for k, s in sorted(by.items())}}, \
        {"step": res, "from": t_from, "to": t_to, "unit": "MW", "source": "RTE Data (production par groupe)"}


def history(params: dict):
    """Depuis la première publication : cumul annuel par jour de l'année (GWh, tous parcs) et, par parc et par mois,
    énergie (GWh) et facteur de charge (énergie / capacité actuelle x heures publiées ; faible tant que le parc se
    construit)."""
    units = _units()
    daily: dict = {}
    months: dict[str, dict] = {}
    for r in query("SELECT * FROM api.offshore_daily()"):
        u = units.get(r["eic"])
        if u is None:
            continue
        daily[r["day"]] = daily.get(r["day"], 0.0) + r["mwh"] / 1000
        # Énergie totale, puis énergie et maximum théorique des seuls groupes à capacité connue (facteur de charge).
        m = months.setdefault(site_of(u["name"]), {}).setdefault(r["day"].strftime("%Y-%m"), [0.0, 0.0, 0.0])
        m[0] += r["mwh"] / 1000
        if u["capacity"]:
            m[1] += r["mwh"] / 1000
            m[2] += u["capacity"] * r["hours"] / 1000
    years: dict[str, list] = {}
    cum: dict[int, float] = {}
    for d, v in sorted(daily.items()):
        cum[d.year] = cum.get(d.year, 0.0) + v
        years.setdefault(str(d.year), []).append([d.timetuple().tm_yday, round(cum[d.year], 1)])
    return {"years": years,
            "months": {s: {m: [round(e, 1), round(k / p, 4) if p else None] for m, (e, k, p) in sorted(ms.items())}
                       for s, ms in sorted(months.items())}}, \
        {"unit": "GWh", "source": "RTE Data (production par groupe), ODRÉ (capacité)"}


def outages(params: dict):
    return outage_rows(params, ("eolien_mer",))


ROUTES = {
    "offshore/plants": plants,
    "offshore/production": production,
    "offshore/history": history,
    "offshore/outages": outages,
    "solar/plants": solar,
}
