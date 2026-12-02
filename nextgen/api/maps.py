"""Endpoints Cartes : capacités de production géolocalisées, facteurs de charge éolien et solaire.

Les rasters de facteur de charge (ERA5, une vidéo H.264 par jour et par filière, 24 images = 24 heures UTC) et les
éoliennes OpenStreetMap (Arrow) sont des fichiers statiques servis par Apache sous /static/ ; l'API ne fait que
lister les jours disponibles. Les séries viennent des fonctions Grafana map.* et entsoe.* (kW, convertis en MW).
"""
import os
import re
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo
from pathlib import Path

from db import BadRequest, param_range, query

STATIC = Path(os.environ.get("ENERGY_STATIC", "/srv/energy/static"))
def years() -> range:
    """Instantanés ODRÉ au 31/12 depuis 2017 ; l'année en cours lit le registre actuel."""
    return range(2017, date.today().year + 1)
# Classes du registre ODRÉ (colonne type de map.generation_capacities), dans l'ordre de la légende Grafana.
TYPES = ["NUCLE", "HYDLQ", "STOCK", "EOLIE", "SOLAI", "BIOEN", "THERM", "MARIN", "GEOTH", "AUTRE"]
PTYPES = {
    "biomass", "fossil_brown_coal_lignite", "fossil_coal_derived_gas", "fossil_gas", "fossil_hard_coal", "fossil_oil",
    "fossil_oil_shale", "fossil_peat", "geothermal", "hydro_pumped_storage", "hydro_run_of_river_and_poundage",
    "hydro_water_reservoir", "marine", "nuclear", "other", "other_renewable", "solar", "waste", "wind_offshore",
    "wind_onshore",
}
CODE = re.compile(r"^[A-Z]{2}$")
EIC = re.compile(r"^[0-9A-Z-]{16}$")
PARIS = ZoneInfo("Europe/Paris")
MAX_DAYS = 400  # période libre : jusqu'à un an, moyennée à l'heure au-delà de 31 jours, au jour au-delà de 92


def _list(params: dict, name: str, ok, default: list[str], most: int) -> list[str]:
    raw = params.get(name)
    vals = [v.strip() for v in raw.split(",") if v.strip()] if raw else default
    if not 1 <= len(vals) <= most or not all(ok(v) for v in vals):
        raise BadRequest(f"{name} : 1 à {most} valeurs valides séparées par des virgules")
    return vals


def _year(params: dict) -> int:
    try:
        year = int(params.get("year", max(years())))
    except ValueError:
        raise BadRequest("year : entier attendu") from None
    if year not in years():
        raise BadRequest(f"year : de {min(years())} à {max(years())}")
    return year


def _capacity_rows(year: int) -> list[dict]:
    # Ordre total (capacité, puis position et nom) : capacity-names renvoie les noms dans le même ordre.
    return query(
        "SELECT * FROM map.generation_capacities(%s) WHERE lon IS NOT NULL AND lat IS NOT NULL"
        " ORDER BY kw_capacity DESC NULLS LAST, lon, lat, name", (year,))


def capacity_names(params: dict):
    """Noms agrégés des unités, dans l'ordre de maps/capacities (chargés après la carte, pour le survol)."""
    year = _year(params)
    names = [(r["name"] or "")[:160] for r in _capacity_rows(year)]
    return names, {"year": year}


def capacities(params: dict):
    """Unités de production géolocalisées d'une année du registre, en colonnes (charge utile réduite)."""
    year = _year(params)
    rows = _capacity_rows(year)
    idx = {t: i for i, t in enumerate(TYPES)}
    out = {"lon": [], "lat": [], "type": [], "mw": [], "gwh": [], "groups": [], "installs": []}
    for r in rows:
        out["lon"].append(round(r["lon"], 4))
        out["lat"].append(round(r["lat"], 4))
        out["type"].append(idx.get(r["type"], len(TYPES) - 1))
        out["mw"].append(None if r["kw_capacity"] is None else round(r["kw_capacity"] / 1000, 3))
        out["gwh"].append(None if r["kwh_year_sliding"] is None else round(r["kwh_year_sliding"] / 1e6, 3))
        out["groups"].append(r["group_count"])
        out["installs"].append(r["installation_count"])
    return {"year": year, "years": list(years()), "types": TYPES, **out}, {"year": year, "count": len(out["lon"])}


def cf_days(params: dict):
    """Jours dont les rasters éolien et solaire existent (static/cf/AAAA/MM/JJ/{w,s}_crf22.mp4)."""
    days = []
    root = STATIC / "cf"
    if root.is_dir():
        for p in root.glob("[0-9][0-9][0-9][0-9]/[0-9][0-9]/[0-9][0-9]"):
            if (p / "w_crf22.mp4").is_file() and (p / "s_crf22.mp4").is_file():
                y, m, d = p.parts[-3:]
                try:
                    days.append(date(int(y), int(m), int(d)))
                except ValueError:
                    continue
    days.sort()
    return {"days": days}, {"count": len(days)}


def _series(rows) -> dict[str, list]:
    out: dict[str, list] = {}
    for r in rows:
        if r["value"] is not None:
            out.setdefault(r["metric"], []).append([r["time"], round(r["value"] / 1000, 2)])
    return out


def _resample(series: dict[str, list], t_from: datetime, t_to: datetime) -> tuple[dict[str, list], str]:
    """Moyenne par heure (> 31 j) ou par jour de Paris (> 92 j), pour garder des réponses de taille raisonnable."""
    span = t_to - t_from
    if span <= timedelta(days=31):
        return series, "publié"
    if span <= timedelta(days=92):
        # En UTC : en heure de Paris, les deux 02:00 du passage à l'heure d'hiver auraient la même clé.
        key, step = (lambda t: t.astimezone(UTC).replace(minute=0, second=0, microsecond=0)), "heure"
    else:
        key, step = (lambda t: datetime.combine(t.astimezone(PARIS).date(), datetime.min.time(), PARIS)), "jour"
    out = {}
    for name, pts in series.items():
        acc: dict[datetime, list] = {}
        for t, v in pts:
            a = acc.setdefault(key(t), [0.0, 0])
            a[0] += v
            a[1] += 1
        out[name] = [[t, round(s / n, 2)] for t, (s, n) in sorted(acc.items())]
    return out, step


def generation(params: dict):
    """Production par pays et filière (A75, pas publié), MW ; série nommée « pays filière »."""
    countries = _list(params, "countries", CODE.match, ["FR"], 12)
    types = _list(params, "types", PTYPES.__contains__, ["wind_onshore", "solar"], 6)
    t_from, t_to = param_range(params, 7, MAX_DAYS)
    # Au-delà de 31 jours, moyennes faites par la base (horaires puis journalières) : les pas publiés sur 400 jours
    # représentent des millions de lignes, au-delà de la mémoire du service.
    span = t_to - t_from
    fn = ("entsoe.generation_per_countries" if span <= timedelta(days=31)
          else "api.generation_hourly" if span <= timedelta(days=92) else "api.generation_daily")
    rows = query(f"SELECT * FROM {fn}(%s, %s, %s, %s)", (countries, types, t_from, t_to))  # fn : une des trois constantes
    series, step = _resample(_series(rows), t_from, t_to)
    return {"series": series}, {"from": t_from, "to": t_to, "countries": countries, "types": types, "step": step}


def units(params: dict):
    """Unités ENTSO-E (A73) des pays et filières choisis : EIC et nom lisible."""
    countries = _list(params, "countries", CODE.match, ["FR"], 40)
    types = _list(params, "types", PTYPES.__contains__, ["wind_offshore", "wind_onshore"], 20)
    rows = query("SELECT * FROM entsoe.units_of_contries_with_production_types(%s, %s)", (countries, types))
    return [{"eic": r["__value"], "name": r["__text"]} for r in rows], {"countries": countries, "types": types}


def unit_generation(params: dict):
    """Production par unité (A73), MW, un an au plus (moyennée au-delà de 31 jours)."""
    eics = _list(params, "units", EIC.match, [], 12)
    t_from, t_to = param_range(params, 7, MAX_DAYS)
    # Une requête par unité : la fonction Grafana nomme ses séries par le nom d'unité, la page les veut par EIC.
    series, names = {}, {}
    for eic in eics:
        rows = query("SELECT * FROM entsoe.generation_per_units(%s, %s, %s)", ([eic], t_from, t_to))
        if rows:
            names[eic] = rows[0]["metric"]
            series[eic] = [s for v in _series(rows).values() for s in v]
    series, step = _resample(series, t_from, t_to)
    return {"series": series, "names": names}, {"from": t_from, "to": t_to, "units": eics, "step": step}


ROUTES = {
    "maps/capacities": capacities,
    "maps/capacity-names": capacity_names,
    "maps/cf-days": cf_days,
    "maps/generation": generation,
    "maps/units": units,
    "maps/unit-generation": unit_generation,
}
