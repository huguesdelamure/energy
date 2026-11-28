"""Endpoints éCO2mix régional temps réel (RTE, open data ODRÉ) : dernière valeur d'un champ par région, pour une
carte des régions."""
import psycopg

from db import BadRequest, query

FIELDS = ("consommation", "thermique", "nucleaire", "eolien", "solaire", "hydraulique", "pompage", "bioenergies",
          "ech_physiques", "stockage_batterie", "destockage_batterie")


def regions(params: dict):
    """Dernière valeur publiée (7 derniers jours) du champ demandé, en MW, pour chaque région collectée.
    field : consommation (défaut), thermique, nucleaire, eolien, solaire, hydraulique, pompage, bioenergies,
    ech_physiques, stockage_batterie, destockage_batterie."""
    field = params.get("field", "consommation")
    if field not in FIELDS:
        raise BadRequest("field : " + ", ".join(FIELDS))
    try:
        rows = query("SELECT * FROM api.eco2mix_latest(%s)", (field,))
        collected = True
    except psycopg.errors.UndefinedFunction:  # 330_api_eco2mix.sql pas encore déployé
        rows, collected = [], False
    out = [{"code": r["region_code"], "name": r["region"], "time": r["time"], "mw": r["mw"]} for r in rows]
    return out, {"field": field, "unit": "MW", "collected": collected,
                 "last": max((r["time"] for r in rows), default=None),
                 "source": "RTE éCO2mix régional temps réel (ODRÉ)"}


ROUTES = {
    "eco2mix/regions": regions,
}
