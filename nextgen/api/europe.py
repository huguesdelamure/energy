"""Endpoints Europe (données ENTSO-E) : mix par pays, comparaison, heatmap, cumul annuel, couverture de la demande,
corrélogrammes."""
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from db import BadRequest, param_range, query

# Filières regroupées en familles, de bas en haut de l'empilement : le pilotable d'abord, le variable au-dessus.
FAMILIES = [
    ("nucleaire", "Nucléaire", ["nuclear"]),
    ("charbon", "Charbon et lignite", ["fossil_hard_coal", "fossil_brown_coal_lignite", "fossil_coal_derived_gas",
                                       "fossil_oil_shale", "fossil_peat"]),
    ("hydraulique", "Hydraulique", ["hydro_run_of_river_and_poundage", "hydro_water_reservoir",
                                    "hydro_pumped_storage", "marine"]),
    ("bio", "Bioénergies et déchets", ["biomass", "waste", "other_renewable", "geothermal"]),
    ("autres", "Fioul et autres", ["fossil_oil", "other", "energy_storage"]),
    ("gaz", "Gaz", ["fossil_gas"]),
    ("eolien", "Éolien", ["wind_onshore", "wind_offshore"]),
    ("solaire", "Solaire", ["solar"]),
]
FAMILY_OF = {p: key for key, _, ps in FAMILIES for p in ps}
STORAGE = {"hydro_pumped_storage", "energy_storage"}  # leur colonne cons = pompage ou charge, tracée sous zéro
NAMES = {
    "AL": "Albanie", "AT": "Autriche", "BA": "Bosnie-Herzégovine", "BE": "Belgique", "BG": "Bulgarie",
    "CH": "Suisse", "CZ": "Tchéquie", "DE": "Allemagne", "DK": "Danemark", "EE": "Estonie", "ES": "Espagne",
    "FI": "Finlande", "FR": "France", "GB": "Royaume-Uni", "GE": "Géorgie", "GR": "Grèce", "HR": "Croatie",
    "HU": "Hongrie", "IE": "Irlande", "IT": "Italie", "LT": "Lituanie", "LV": "Lettonie", "MD": "Moldavie",
    "ME": "Monténégro", "MK": "Macédoine du Nord", "NL": "Pays-Bas", "NO": "Norvège", "PL": "Pologne",
    "PT": "Portugal", "RO": "Roumanie", "RS": "Serbie", "SE": "Suède", "SI": "Slovénie", "SK": "Slovaquie",
    "UA": "Ukraine", "XK": "Kosovo",
}
PARIS = ZoneInfo("Europe/Paris")


def countries(params: dict):
    rows = query("SELECT * FROM api.entsoe_countries()")
    out = [{"code": r["code"], "name": NAMES.get(r["code"], r["name"])} for r in rows]
    return sorted(out, key=lambda c: c["name"]), {}


def mix(params: dict):
    """Production par famille de filières, stockage sous zéro, consommation, pour un pays.

    Pas horaire jusqu'à 32 jours, journalier au-delà (agg.entsoe_gen_daily, jour civil de Paris ; un jour à moins
    de 20 heures publiées compte comme manquant). Un pas manquant d'une filière publiée régulièrement est un trou
    (null) pour sa famille, jamais un zéro. La fenêtre s'arrête au dernier pas publié par toutes les filières à jour :
    les publications tardives ne font pas plonger l'empilement.
    """
    country = (params.get("country") or "FR").upper()
    if country not in NAMES:
        raise BadRequest("country : code pays ENTSO-E attendu")
    t_from, t_to = param_range(params, 7, 20 * 366)
    # Clés en secondes Unix : les datetime avec fuseau sont lents à hacher et comparer.
    gen: dict[str, dict[int, float]] = {}
    cons: dict[int, float] = {}
    load: dict[int, float] = {}
    partial: dict[str, dict[int, float]] = {}
    if t_to - t_from <= timedelta(days=32):
        step = "hour"
        for r in query("SELECT * FROM api.country_mix(%s, %s, %s)", (country, t_from, t_to)):
            t = int(r["time"].timestamp())
            if r["gen"] is not None:
                gen.setdefault(r["ptype"], {})[t] = r["gen"]
            if r["ptype"] in STORAGE and r["cons"]:
                cons[t] = cons.get(t, 0) + r["cons"]
        for r in query("SELECT * FROM api.country_load(%s, %s, %s)", (country, t_from, t_to)):
            load[int(r["time"].timestamp())] = r["mw"]
    else:
        step = "day"
        d_from, d_to = t_from.astimezone(PARIS).date(), t_to.astimezone(PARIS).date()
        for r in query("SELECT * FROM api.country_mix_daily(%s, %s, %s)", (country, d_from, d_to)):
            t = int(datetime.combine(r["day"], datetime.min.time(), PARIS).timestamp())
            if r["hours"] < 20:
                # Jour partiel : trou pour une filière publiée en continu, énergie du jour (moyenne x heures / 24)
                # pour une filière publiée seulement quand elle produit (voir value() plus bas).
                if r["gen"] is not None and r["ptype"] != "total":
                    partial.setdefault(r["ptype"], {})[t] = r["gen"] * r["hours"] / 24
                continue
            if r["ptype"] == "total":
                load[t] = r["gen"]
                continue
            if r["gen"] is not None:
                gen.setdefault(r["ptype"], {})[t] = r["gen"]
            if r["ptype"] in STORAGE and r["cons"]:
                cons[t] = cons.get(t, 0) + r["cons"]

        for p, vals in partial.items():
            gen.setdefault(p, vals)  # filière qui n'a que des jours partiels : clairsemée par construction

    meta = {"from": t_from, "to": t_to, "step": step}
    if not gen:
        return {"country": country, "name": NAMES[country], "step": step, "times": [], "families": [],
                "storage": None, "load": []}, meta

    t0 = min(min(s) for s in gen.values())
    t_max = max(max(s) for s in gen.values())
    grid = _grid(t0, t_max, step)
    span = {p: (min(s), max(s)) for p, s in gen.items()}
    # Filière à jour : publiée jusqu'à moins de 24 h ou 7 jours du dernier pas. Elle seule fixe la fin du graphique ;
    # une filière qui a cessé de publier (nucléaire allemand depuis avril 2023) vaut 0 après sa dernière valeur.
    late = 86400 if step == "hour" else 7 * 86400
    current = [p for p, (_, b) in span.items() if b >= t_max - late]
    last = min(span[p][1] for p in current)
    times = [t for t in grid if t <= last]

    # Filière dense : publiée à au moins 90 % des pas de sa période d'activité ; un pas manquant est alors un vrai
    # trou. Une filière clairsemée (publiée seulement quand elle produit) vaut 0 quand elle manque.
    dense = {}
    for p, (a, b) in span.items():
        dense[p] = len(gen[p]) >= 0.9 * sum(1 for t in grid if a <= t <= b)

    def value(p: str, t: int) -> float | None:
        v = gen[p].get(t)
        if v is not None:
            return v
        a, b = span[p]
        if t < a or t > b:
            return 0.0
        return None if dense[p] else partial.get(p, {}).get(t, 0.0)

    families = []
    for key, label, ptypes in FAMILIES:
        mine = [p for p in ptypes if p in gen]
        if not mine:
            continue
        values = []
        for t in times:
            vs = [value(p, t) for p in mine]
            values.append(None if any(v is None for v in vs) else round(sum(vs), 1))
        if any(values):
            families.append({"key": key, "label": label, "ptypes": mine, "values": values})

    storage = [round(-cons[t], 1) if t in cons else 0 for t in times] if cons else None
    loads = [load.get(t) for t in times]
    if step == "day" and len(times) > 400:
        # Au-delà de 400 jours, moyennes hebdomadaires (mensuelles au-delà de 2 000) : sinon plus d'un point par pixel.
        step = "week" if len(times) <= 2000 else "month"
        times, cols = _resample(times, [f["values"] for f in families] + [storage or [], loads], step)
        for f, col in zip(families, cols):
            f["values"] = col
        storage = cols[-2] if storage else None
        loads = cols[-1]
    return {
        "country": country,
        "name": NAMES[country],
        "step": step,
        "times": [datetime.fromtimestamp(t, PARIS) for t in times],
        "last": datetime.fromtimestamp(last, PARIS),
        "families": families,
        "storage": storage,
        "load": [None if v is None else round(v, 1) for v in loads],
    }, meta


def _grid(t0: int, t1: int, step: str) -> list[int]:
    """Pas réguliers de t0 à t1 inclus (secondes Unix) : heures, ou jours civils de Paris (23 ou 25 h aux
    changements d'heure)."""
    if step == "hour":
        return list(range(t0, t1 + 1, 3600))
    d0 = datetime.fromtimestamp(t0, PARIS).date()
    d1 = datetime.fromtimestamp(t1, PARIS).date()
    return [int(datetime.combine(d0 + timedelta(days=i), datetime.min.time(), PARIS).timestamp())
            for i in range((d1 - d0).days + 1)]


def _resample(times: list[int], cols: list[list], step: str) -> tuple[list[int], list[list]]:
    """Moyennes par semaine (lundi) ou par mois civil, de séries journalières. Une période où moins de 70 % des
    jours sont renseignés est un trou."""
    def key(t: int):
        d = datetime.fromtimestamp(t, PARIS).date()
        return d - timedelta(days=d.weekday()) if step == "week" else d.replace(day=1)

    buckets: dict = {}
    for i, t in enumerate(times):
        buckets.setdefault(key(t), []).append(i)
    out_t = [int(datetime.combine(k, datetime.min.time(), PARIS).timestamp()) for k in buckets]
    out = []
    for col in cols:
        res = []
        for k, idx in buckets.items():
            size = len(idx)
            vs = [col[i] for i in idx if i < len(col) and col[i] is not None]
            res.append(round(sum(vs) / len(vs), 1) if vs and len(vs) >= 0.7 * size else None)
        out.append(res)
    return out_t, out


# --- Vues reprises des dashboards Grafana « Europe electricity », sur les fonctions entsoe.* d'origine -------------
# Ces fonctions rendent des kW et des kWh (unités Grafana) : converties ici en MW, TWh. Les filières sont passées en
# littéral de tableau non typé ('{a,b}') : energy_api n'a pas accès au type public.production_type pour un cast.

PTYPES = [
    "biomass", "fossil_brown_coal_lignite", "fossil_coal_derived_gas", "fossil_gas", "fossil_hard_coal", "fossil_oil",
    "fossil_oil_shale", "fossil_peat", "geothermal", "hydro_pumped_storage", "hydro_run_of_river_and_poundage",
    "hydro_water_reservoir", "marine", "nuclear", "other", "other_renewable", "solar", "waste", "wind_offshore",
    "wind_onshore",
]
AREA_TYPES = {"cty", "bzn", "cta"}
BUCKETS = ["1 hour", "1 day", "1 week", "1 month", "1 year"]


def _csv(params: dict, name: str, default: list[str], allowed=None, max_n: int = 40) -> list[str]:
    raw = params.get(name)
    vals = [v.strip() for v in raw.split(",") if v.strip()] if raw is not None else list(default)
    if len(vals) > max_n:
        raise BadRequest(f"{name} : {max_n} valeurs au plus")
    for v in vals:
        if allowed is not None and v not in allowed:
            raise BadRequest(f"{name} : valeur inconnue {v}")
        if allowed is None and (len(v) > 16 or not all(c.isalnum() or c in "_-" for c in v)):
            raise BadRequest(f"{name} : code invalide {v}")
    return vals


def _pg_array(vals: list[str]) -> str:
    """Littéral de tableau ('{a,b}') pour un paramètre enum[] que Postgres type d'après la signature."""
    return "{" + ",".join(vals) + "}"


def _bucket(rows, step: str):
    """Moyennes par heure ou par jour (Paris) de séries [t, v] ; step 'native' : inchangé."""
    if step == "native":
        return rows
    acc: dict = {}
    for t, v in rows:
        # Heure en UTC : en heure de Paris, les deux 02:00 du passage à l'heure d'hiver ont la même clé (fold ignoré).
        if step == "hour":
            k = t.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
        else:
            k = t.astimezone(PARIS).replace(hour=0, minute=0, second=0, microsecond=0)
        a = acc.setdefault(k, [0.0, 0])
        a[0] += v
        a[1] += 1
    return [[k, round(a / n, 1)] for k, (a, n) in sorted(acc.items())]


def compare(params: dict):
    """Production de plusieurs pays x filières (entsoe.generation_per_countries), une série par couple, en MW.
    Pas publié jusqu'à 8 jours, moyennes horaires jusqu'à 62 jours, journalières au-delà (agrégat, depuis 2015)."""
    cs = _csv(params, "countries", ["DE", "FR", "ES"], NAMES, 36)
    ts = _csv(params, "types", ["nuclear", "solar", "wind_onshore"], PTYPES, 6)
    if -(-len(cs) // 6) * len(ts) > 6:  # même règle que la page : 6 couleurs x 6 motifs
        raise BadRequest("trop de séries : 6 filières pour 6 pays, 3 pour 12, 2 pour 18, 1 pour 36")
    if not cs or not ts:
        raise BadRequest("au moins un pays et une filière")
    t_from, t_to = param_range(params, 7, 20 * 366)
    span = t_to - t_from
    step = "native" if span <= timedelta(days=8) else "hour" if span <= timedelta(days=62) else "day"
    series: dict[str, list] = {}
    if step == "day":
        # Au-delà de 62 jours : agrégat journalier (mêmes moyennes que _bucket, sans rapatrier les pas de 15 min).
        d0, d1 = t_from.astimezone(PARIS).date(), t_to.astimezone(PARIS).date()
        for c in cs:
            for r in query("SELECT * FROM api.country_mix_daily(%s, %s, %s)", (c, d0, d1)):
                if r["ptype"] in ts and r["gen"] is not None and r["hours"] >= 20:
                    t = datetime.combine(r["day"], datetime.min.time(), PARIS)
                    series.setdefault(f"{c} {r['ptype']}", []).append([t, round(r["gen"], 1)])
        out = series
    else:
        for r in query("SELECT * FROM entsoe.generation_per_countries(%s, %s, %s, %s)", (cs, ts, t_from, t_to)):
            series.setdefault(r["metric"], []).append([r["time"], r["value"] / 1000])
        out = {k: _bucket(v, step) for k, v in series.items()}
    if step == "native":
        out = {k: [[t, round(v, 1)] for t, v in rows] for k, rows in out.items()}
    return {"step": step, "series": out}, {"from": t_from, "to": t_to, "countries": cs, "types": ts}


def heatmap(params: dict):
    """Production jour x heure (heure de Bruxelles), sommée sur les pays et filières (entsoe.generation_heatmap).
    La fonction rend l'énergie de chaque heure en kWh : divisée par 1000, c'est la puissance moyenne en MW."""
    cs = _csv(params, "countries", ["DE", "ES", "FR"], NAMES, 36)
    ts = _csv(params, "types", ["solar"], PTYPES, 20)
    if not cs or not ts:
        raise BadRequest("au moins un pays et une filière")
    t_from, t_to = param_range(params, 365, 2 * 366 + 1)
    days: dict = {}
    for r in query("SELECT * FROM entsoe.generation_heatmap(%s, %s, %s, %s, 1.2)", (cs, ts, t_from, t_to)):
        days.setdefault(r["time"], [None] * 24)[int(r["metric"])] = round(r["value"] / 1000, 1)
    keys = sorted(days)
    return {"days": keys, "values": [days[k] for k in keys]}, {"from": t_from, "to": t_to, "countries": cs, "types": ts}


def cumulative(params: dict):
    """Production cumulée depuis le 1er janvier, une série par année superposée sur l'année en cours (TWh), heures
    équivalent pleine puissance (production / capacité installée A68 de l'année), et table des capacités."""
    cs = _csv(params, "countries", ["DE", "FR", "ES"], NAMES, 36)
    ts = _csv(params, "types", ["solar"], PTYPES, 20)
    this_year = datetime.now(PARIS).year
    years = [int(y) for y in _csv(params, "years", [str(y) for y in range(2015, this_year + 1)],
                                   {str(y) for y in range(2015, this_year + 1)}, 20)]
    if not cs or not ts or not years:
        raise BadRequest("au moins un pays, une filière et une année")
    t0 = datetime(this_year, 1, 1, tzinfo=PARIS)
    t1 = datetime(this_year + 1, 1, 1, tzinfo=PARIS)
    series: dict[str, list] = {}
    for r in query("SELECT * FROM entsoe.generation_cumsum_per_day_for_year(%s, %s, %s::int[], %s, %s)",
                   (cs, ts, years, t0, t1)):
        series.setdefault(r["metric"], []).append([
            r["time"], round(r["kwh"] / 1e9, 4),
            None if r["flh"] is None else round(r["flh"], 1),
        ])
    caps = [
        {"country": r["country"], "type": r["production_type"], "year": r["year"],
         "mw": None if r["capacity"] is None else round(r["capacity"] / 1000, 1)}
        for r in query("SELECT * FROM entsoe.capacities_per_countries_prod_types_years(%s, %s, %s::int[])", (cs, ts, years))
    ]
    return {"base_year": this_year, "series": dict(sorted(series.items())), "capacities": caps}, {
        "countries": cs, "types": ts, "years": years}


def coverage(params: dict):
    """Couverture de la demande (production des filières / consommation, heure par heure) pour 1 à 3 ensembles
    pays x filières : monotone (800 points), histogramme (100 classes) et statistiques, comme le dashboard Grafana.
    Un ensemble dont le pays vaut « null » ou est vide est ignoré. scale : production ramenée à la consommation."""
    t_from, t_to = param_range(params, 30, 3 * 366 + 1)
    scale = params.get("scale", "false") == "true"
    defaults = [["FR"], ["DE"], ["ES"]]
    dtypes = ["hydro_water_reservoir", "nuclear", "other_renewable", "solar", "wind_offshore", "wind_onshore",
              "hydro_run_of_river_and_poundage"]
    out = []
    for i in (1, 2, 3):
        cs = [c for c in _csv(params, f"countries{i}", defaults[i - 1], set(NAMES) | {"null"}, 36) if c != "null"]
        ts = _csv(params, f"types{i}", dtypes, PTYPES, 20)
        if not cs or not ts:
            out.append(None)
            continue
        cum, histo, stats = [], [], {}
        for r in query("SELECT * FROM entsoe.cum_histo_per_countries_prod_types(%s, %s, %s, %s, 800, 100, %s)",
                       (cs, ts, t_from, t_to, scale)):
            if r["metric"] == "cum":
                cum.append([round(r["order"] * 100, 3), round(r["share"] * 100, 3)])
            elif r["metric"] == "histo":
                # densité par unité de ratio = % du temps par point de couverture
                histo.append([round(r["order"] * 100, 3), round(r["share"], 4)])
            else:
                stats[r["metric"]] = r["share"]
        out.append({"countries": cs, "types": ts, "cum": sorted(cum), "histo": sorted(histo), "stats": stats})
    return {"series": out}, {"from": t_from, "to": t_to, "scale": scale}


def zones(params: dict):
    """Zones d'un type d'aire (pays, zone de prix, zone de réglage), pour le corrélogramme."""
    at = params.get("area_type", "cty")
    if at not in AREA_TYPES:
        raise BadRequest("area_type : cty, bzn ou cta")
    return [r["code"] for r in query("SELECT * FROM entsoe.map_code_per_type(%s)", (at,))], {"area_type": at}


def correlation(params: dict):
    """Coefficients de Pearson entre séries (zone x filière, « total » = consommation), un corrélogramme par
    largeur d'intervalle (entsoe.correlatogram)."""
    at = params.get("area_type", "cty")
    if at not in AREA_TYPES:
        raise BadRequest("area_type : cty, bzn ou cta")
    zs = _csv(params, "zones", ["DE", "ES", "FR", "BE"], None, 12)
    ts = _csv(params, "types", ["solar", "wind_onshore", "total"], set(PTYPES) | {"total"}, 8)
    bs = _csv(params, "buckets", ["1 hour", "1 day", "1 week", "1 month"], set(BUCKETS), 5)
    if not zs or not ts or not bs:
        raise BadRequest("au moins une zone, une filière et un intervalle")
    t_from, t_to = param_range(params, 365, 11 * 366)
    out = {}
    for b in bs:
        rows = query("SELECT * FROM entsoe.correlatogram(%s, %s, %s, %s, %s, %s)",
                     (at, zs, _pg_array(ts), b, t_from, t_to))
        out[b] = [[r["metric1"], r["metric2"], None if r["value"] is None else round(r["value"], 3)] for r in rows]
    return {"buckets": out}, {"from": t_from, "to": t_to, "area_type": at, "zones": zs, "types": ts}


ROUTES = {
    "europe/countries": countries,
    "europe/mix": mix,
    "europe/compare": compare,
    "europe/heatmap": heatmap,
    "europe/cumulative": cumulative,
    "europe/coverage": coverage,
    "europe/zones": zones,
    "europe/correlation": correlation,
}
