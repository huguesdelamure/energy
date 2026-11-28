"""Endpoints Monde (Ember) : mosaïque production x intensité CO2, facteurs d'émission, cascade de variations.

Réutilise telles quelles les fonctions ember.* des dashboards Grafana « Electricity production x CO2 intensity
mosaic » (Q9d2hcb4k) et « Change in production, exchange and demand » (d6be5f33).
"""
import re
from datetime import date

from db import BadRequest, query

PERIODS = ("year", "month")
REGIONS = ("worlds_countries", "Africa", "Asia", "Europe", "Latin America and Caribbean", "Middle East",
           "North America", "Oceania", "EU", "OECD", "G20", "G7", "worlds_regions")
FACTORS = ("Oberschelp2019_Jordaans2022_UNECE2022_IPCC2014_Ember", "UNECE2022_IPCC2014_Ember", "IPCC2014_Ember")
CATEGORIES = ("gen", "gen_agg")
DURATION = re.compile(r"^\d{1,3} (mons?|years?)$")


def _choice(params: dict, name: str, allowed: tuple, default: str) -> str:
    v = params.get(name) or default
    if v not in allowed:
        raise BadRequest(f"{name} : valeur inconnue")
    return v


def _date(params: dict, name: str, required: bool = True) -> date | None:
    v = params.get(name)
    if not v:
        if required:
            raise BadRequest(f"{name} : date AAAA-MM-JJ attendue")
        return None
    try:
        return date.fromisoformat(v)
    except ValueError:
        raise BadRequest(f"{name} : date AAAA-MM-JJ attendue") from None


def _area(params: dict) -> str:
    v = params.get("area") or "Europe"
    if len(v) > 80:
        raise BadRequest("area : nom trop long")
    return v


def dates(params: dict):
    """Dates disponibles pour une période et une région (variable « time » de la mosaïque), la plus récente d'abord."""
    period = _choice(params, "period", PERIODS, "year")
    region = _choice(params, "region", REGIONS, "worlds_countries")
    rows = query("SELECT * FROM ember.get_date_from_period_region(%s, %s)", (period, region))
    return [{"label": r["__text"], "value": r["__value"]} for r in rows], {"period": period, "region": region}


def mosaic(params: dict):
    """Une ligne par pays (ou par région) : production (TWh), intensité (gCO2e/kWh), nom, région."""
    period = _choice(params, "period", PERIODS, "year")
    region = _choice(params, "region", REGIONS, "worlds_countries")
    factors = _choice(params, "factors", FACTORS, FACTORS[0])
    t = _date(params, "time")
    rows = query("SELECT * FROM ember.production_intensity_per_time_area_config(%s, %s, %s, %s)",
                 (period, region, t.isoformat(), factors))
    data = [[r["production"], r["intensity"], r["area_name"], r["region_name"]] for r in rows]
    return data, {"period": period, "region": region, "time": t, "factors": factors,
                  "columns": ["production", "intensity", "area", "region"]}


def factors(params: dict):
    f = _choice(params, "factors", FACTORS, FACTORS[0])
    return query("SELECT * FROM ember.emission_factors(%s)", (f,)), {"factors": f}


def areas(params: dict):
    return [r["area"] for r in query("SELECT * FROM ember.get_area_name()")], {}


def from_dates(params: dict):
    """Dates de début possibles : sans from1, celles de la première période ; avec from1, celles de la seconde."""
    area = _area(params)
    period = _choice(params, "period", PERIODS, "month")
    from1 = _date(params, "from1", required=False)
    if from1:
        rows = query("SELECT * FROM ember.get_from_date(%s, %s, %s)", (area, period, from1.isoformat()))
    else:
        rows = query("SELECT * FROM ember.get_from_date(%s, %s)", (area, period))
    return [{"label": r["__text"], "value": r["__value"]} for r in rows], {"area": area, "period": period}


def durations(params: dict):
    area = _area(params)
    period = _choice(params, "period", PERIODS, "month")
    from1, from2 = _date(params, "from1"), _date(params, "from2")
    rows = query("SELECT * FROM ember.get_duration(%s, %s, %s, %s)", (area, period, from1.isoformat(), from2.isoformat()))
    return [{"label": r["__text"], "value": r["__value"]} for r in rows], {}


def waterfall(params: dict):
    """Variations (TWh) de la période 2 par rapport à la période 1. Conventions Ember/Grafana : Exchange > 0 = plus
    d'import net ; Demand vaut -Δdemande (la cascade se referme : ΣΔproduction + ΔExchange + Demand = 0)."""
    category = _choice(params, "category", CATEGORIES, "gen")
    area = _area(params)
    period = _choice(params, "period", PERIODS, "month")
    from1, from2 = _date(params, "from1"), _date(params, "from2")
    duration = params.get("duration") or ""
    if not DURATION.match(duration):
        raise BadRequest("duration : intervalle attendu (ex. 11 mons, 1 year)")
    rows = query("SELECT * FROM ember.get_waterfall(%s, %s, %s, %s, %s, %s)",
                 (category, area, period, from1.isoformat(), from2.isoformat(), duration))
    return [{"label": r["x"], "delta": r["y"]} for r in rows], {
        "category": category, "area": area, "period": period, "from1": from1, "from2": from2, "duration": duration}


ROUTES = {
    "world/dates": dates,
    "world/mosaic": mosaic,
    "world/factors": factors,
    "world/areas": areas,
    "world/from": from_dates,
    "world/durations": durations,
    "world/waterfall": waterfall,
}
