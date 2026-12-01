"""Endpoints Éolien et solaire (ODRÉ) : facteur de charge par année d'installation, couverture du registre.

Réutilise telles quelles les fonctions odre.* du dashboard Grafana « Onshore wind capacity factor per installation
year » (KhwOJrB4k). Les séries de référence IRENA et RTE étaient saisies en CSV dans le dashboard (Infinity) : elles
sont recopiées ici à l'identique.
"""
import re
from datetime import UTC

from db import BadRequest, query

# Constantes du dashboard : éolien terrestre.
FILIERE, COMBUSTIBLE, TECHNOLOGIE = "EOLIE", "", "TERRE"
NUM = re.compile(r"^\d{0,4}(\.\d{1,6})?$")

# IRENA, Renewable power generation costs 2020 et 2021 : facteur de charge éolien terrestre par année de mise en service.
IRENA = [
    (1991, 0.223525983), (1992, 0.211377653), (1993, 0.199482488), (1994, 0.196210939), (1995, 0.192728369),
    (1996, 0.190571762), (1997, 0.197529346), (1998, 0.198471099), (1999, 0.200753069), (2000, 0.209862859),
    (2001, 0.224533758), (2002, 0.206393833), (2003, 0.255966128), (2004, 0.240549872), (2005, 0.231827591),
    (2006, 0.239693776), (2007, 0.240635529), (2008, 0.243336494), (2009, 0.260064838), (2010, 0.263914612),
    (2011, 0.263576663), (2012, 0.26320691), (2013, 0.263130373), (2014, 0.264072127), (2015, 0.267217106),
    (2016, 0.275580962), (2017, 0.26604708), (2018, 0.304308382), (2019, 0.325756861), (2020, 0.325421719),
    (2021, 0.358774492),
]
# RTE, éolien terrestre : facteur de charge (%), production (TWh), capacité (GW) par année de production.
RTE_TOTAL = {
    2014: (22.5, 16.97345586, 9.3032916), 2015: (24.5, 21.11219458, 10.313627), 2016: (22, 20.94600814, 11.794833),
    2017: (21.8, 23.97955075, 13.5088149), 2018: (22.8, 28.09287979, 15.0675319),
    2019: (24.5, 33.77625003, 16.4586633), 2020: (26.6, 39.63773381, 17.5867628),
    2021: (23.2, 36.87410015, 18.7209954), 2022: (22, 38.01718459, 21.16),
}
# RTE : capacité installée dans l'année (GW), par année d'installation.
RTE_INSTALLED = {2014: 1.096, 2015: 1.01, 2016: 1.481, 2017: 1.714, 2018: 1.559, 2019: 1.391, 2020: 1.128,
                 2021: 1.134, 2022: 1.941}


def _years() -> tuple[list[int], int]:
    """Années de production en base (décroissantes) et celle des 12 derniers mois (registre courant)."""
    ys = [r["year"] for r in query("SELECT year FROM odre.production_years()")]
    return ys, ys[0]


def _args(params: dict) -> tuple:
    known, rolling = _years()
    raw = params.get("years") or str(rolling - 1)
    try:
        years = sorted({int(y) for y in raw.split(",") if y.strip()}, reverse=True)
    except ValueError:
        raise BadRequest("years : années séparées par des virgules") from None
    if not years or any(y not in known for y in years):
        raise BadRequest(f"years : parmi {', '.join(map(str, known))}")
    vals = []
    for name, default in (("min_cf", "0.01"), ("max_cf", "0.5"), ("min_count", "10")):
        v = params.get(name, default).strip()
        if not NUM.match(v):
            raise BadRequest(f"{name} : nombre attendu (vide = pas de filtre)")
        vals.append(v)
    return ([FILIERE], [COMBUSTIBLE], [TECHNOLOGIE], years, *vals)


def _meta(a: tuple) -> dict:
    return {"years": a[3], "min_cf": a[4], "max_cf": a[5], "min_count": a[6]}


SIG = "%s::text[], %s::text[], %s::text[], %s::int[], %s, %s, %s"


def years(params: dict):
    ys, rolling = _years()
    return ys, {"rolling": rolling, "default": rolling - 1}


def cf_vintage(params: dict):
    """Facteur de charge moyen (pondéré par la puissance) par année d'installation, ODRÉ et IRENA."""
    a = _args(params)
    rows = query(f"SELECT * FROM odre.capacity_factor_per_installation_year({SIG})", a)
    odre = [[r["time"].astimezone(UTC).year, r["ODRE average"]] for r in rows]  # 1er janvier 00:00 UTC
    return {"odre": odre, "irena": IRENA}, _meta(a)


def violin(params: dict):
    """Une ligne par installation et année de production : année d'installation, facteur de charge, détail."""
    a = _args(params)
    rows = query(f"SELECT * FROM odre.data_per_installation_year({SIG})", a)
    cols = ["year_start", "cf_inst", "nom_installation", "nb_groupes", "nb_installations",
            "energie_annuelle_glissante_injectee", "puis_max_installee", "puis_max_rac", "commune", "departement",
            "region", "regime", "date_mise_en_service", "year_prod"]
    return {"columns": cols, "rows": [[r[c] for c in cols] for r in rows]}, _meta(a)


def coverage(params: dict):
    """Couverture du registre ODRÉ filtré par rapport aux chiffres RTE : par année de production (production,
    capacité, facteur de charge) et par année d'installation (capacité installée). Sans chiffre RTE (après 2022), colonnes RTE nulles."""
    a = _args(params)
    total = []
    for r in query(f"SELECT * FROM odre.total_per_year({SIG})", a):
        rte = RTE_TOTAL.get(r["year"], (None, None, None))
        total.append({"year": r["year"], "cf_odre": r["cf_odre"], "prod_odre": r["prod_odre"], "cap_odre": r["cap_odre"],
                      "cf_rte": rte[0], "prod_rte": rte[1], "cap_rte": rte[2],
                      "prod_share": r["prod_odre"] / rte[1] if rte[1] and r["prod_odre"] is not None else None,
                      "cap_share": r["cap_odre"] / rte[2] if rte[2] and r["cap_odre"] is not None else None})
    installed = []
    for r in query(f"SELECT * FROM odre.cap_inst_per_year({SIG})", a):
        rte = RTE_INSTALLED.get(r["inst_year"])
        if rte is None and r["inst_year"] < max(RTE_INSTALLED):
            continue
        installed.append({"inst_year": r["inst_year"], "prod_year": r["prod_year"], "cap_inst_odre": r["cap_inst_odre"],
                          "cap_inst_rte": rte, "share": r["cap_inst_odre"] / rte if rte else None})
    return {"total": sorted(total, key=lambda x: x["year"]),
            "installed": sorted(installed, key=lambda x: (x["prod_year"], x["inst_year"]))}, _meta(a)


ROUTES = {
    "odre/years": years,
    "odre/cf-vintage": cf_vintage,
    "odre/violin": violin,
    "odre/coverage": coverage,
}
