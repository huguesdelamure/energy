"""Endpoints du parc nucléaire (données RTE : production par unité, messages REMIT)."""
import re
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from db import BadRequest, param_range, query

PARIS = ZoneInfo("Europe/Paris")
SITES = {
    "BELLEVILLE": "BEL", "BLAYAIS": "BLA", "BUGEY": "BUG", "CATTENOM": "CAT", "CHINON": "CHB", "CHOOZ": "CHO",
    "CIVAUX": "CIV", "CRUAS": "CRU", "DAMPIERRE": "DAM", "FESSENHEIM": "FSH", "FLAMANVILLE": "FLA",
    "GOLFECH": "GOL", "GRAVELINES": "GRA", "NOGENT": "NOG", "PALUEL": "PAL", "PENLY": "PEN", "ST ALBAN": "SAL",
    "ST LAURENT": "SLB", "TRICASTIN": "TRI",
}
FAR = datetime(9999, 1, 1, tzinfo=UTC)
# Paliers du parc EDF (série de conception), par site ; Flamanville 3 est l'EPR.
PALIERS = {
    "BUGEY": "CP0", "FESSENHEIM": "CP0",
    "BLAYAIS": "CP1", "DAMPIERRE": "CP1", "GRAVELINES": "CP1", "TRICASTIN": "CP1",
    "CHINON": "CP2", "CRUAS": "CP2", "ST LAURENT": "CP2",
    "FLAMANVILLE": "P4", "PALUEL": "P4", "ST ALBAN": "P4",
    "BELLEVILLE": "P'4", "CATTENOM": "P'4", "GOLFECH": "P'4", "NOGENT": "P'4", "PENLY": "P'4",
    "CHOOZ": "N4", "CIVAUX": "N4",
}


def palier_of(name: str) -> str | None:
    return "EPR" if name == "FLAMANVILLE 3" else PALIERS.get(site_of(name))


def site_of(name: str) -> str:
    return name.rsplit(" ", 1)[0]


def code_of(name: str) -> str:
    site, n = name.rsplit(" ", 1)
    return SITES.get(site, site[:3]) + n


def units() -> list[dict]:
    rows = query("SELECT * FROM api.nuclear_units()")
    for u in rows:
        u["code"] = code_of(u["name"])
        u["site"] = site_of(u["name"])
        u["palier"] = palier_of(u["name"])
    return rows


def find_unit(params: dict) -> dict:
    key = (params.get("unit") or "").upper()
    for u in units():
        if key in (u["code"], u["eic"]):
            return u
    raise BadRequest("unit : code de tranche (CAT1) ou EIC attendu")


def outage_kinds(as_of: datetime | None = None) -> dict[str, dict]:
    """Type estimé (ASR, VP, VD, VC) des arrêts programmés, par identifiant REMIT : voir 350_api_nuclear_outages.sql."""
    rows = query("SELECT * FROM api.nuclear_outage_kinds(%s)", (as_of or datetime.now(UTC),))
    return {r["identifier"]: {"kind": r["kind"], "planned_days": r["planned_days"]} for r in rows if r["kind"]}


class Timeline:
    """Disponibilité en escalier d'une tranche, depuis ses paliers REMIT (dernière version de chaque message).

    Plusieurs messages peuvent se recouvrir : la disponibilité est le minimum des paliers actifs, et le palier
    retenu (type, motif) est celui qui donne ce minimum.
    """

    def __init__(self, unit: dict, segs: list[dict]):
        self.cap = unit["capacity"]
        self.start = unit["in_service_from"]
        self.until = unit["in_service_until"]
        self.segs = segs

    def at(self, t: datetime) -> tuple[float, dict | None]:
        if (self.start and t < self.start) or (self.until and t >= self.until):
            return 0.0, None
        best, seg = self.cap, None
        for s in self.segs:
            if s["s"] <= t < s["e"] and s["available"] < best:
                best, seg = s["available"], s
        return best, seg

    def steps(self, lo: datetime, hi: datetime) -> list[tuple[datetime, datetime, float, dict | None]]:
        pts = {lo, hi}
        for s in self.segs:
            pts |= {x for x in (s["s"], s["e"]) if lo < x < hi}
        for x in (self.start, self.until):
            if x and lo < x < hi:
                pts.add(x)
        pts = sorted(pts)
        out = []
        for a, b in zip(pts, pts[1:]):
            v, seg = self.at(a)
            if out and out[-1][2] == v and out[-1][3] is seg:
                out[-1] = (out[-1][0], b, v, seg)
            else:
                out.append((a, b, v, seg))
        return out

    def back_at(self, t: datetime) -> datetime | None:
        """Premier instant après t où la tranche retrouve sa pleine puissance selon les messages publiés."""
        hi = max([s["e"] for s in self.segs] + [t]) + timedelta(seconds=1)
        for a, _, v, _ in self.steps(t, hi):
            if v >= self.cap - 1:
                return a
        return None


NEXT_STEP = re.compile(r"(?:prochain palier|next step)\s*:\s*(\d+)\s*MW", re.I)


def next_step(seg: dict | None) -> int | None:
    """Palier suivant d'une remontée, quand le message le précise (« Prochain palier : 388 MW »)."""
    m = NEXT_STEP.search((seg or {}).get("remarks") or "")
    return int(m.group(1)) if m else None


def since_at(unit: dict, segs: list[dict], t: datetime) -> datetime | None:
    """Début de l'arrêt (ou de la baisse) en cours à t : messages qui s'enchaînent, à une heure près."""
    avail = min((s["available"] for s in segs if s["s"] <= t < s["e"]), default=unit["capacity"])
    if avail >= unit["capacity"] - 1:
        return None
    limit = 0 if avail <= 0 else unit["capacity"] - 1
    start = t
    for s in sorted((s for s in segs if s["s"] <= t and s["available"] <= limit), key=lambda s: s["e"], reverse=True):
        if s["e"] < start - timedelta(hours=1):
            break
        start = min(start, s["s"])
    return start


def is_forced(seg: dict | None) -> bool:
    return bool(seg) and seg["type"] != "PLANNED"


def _as_of(params: dict) -> datetime | None:
    """Date d'état REMIT (as_of=2026-10-01) : messages publiés jusqu'à la fin de ce jour UTC, comme les « update »
    des dashboards Grafana (rang du jour de publication UTC). Absente : état actuel."""
    v = params.get("as_of")
    if not v:
        return None
    try:
        d = datetime.fromisoformat(v)
    except ValueError:
        raise BadRequest("as_of : date ISO attendue") from None
    if not datetime(2015, 1, 1).date() <= d.date() <= datetime(2100, 1, 1).date():
        raise BadRequest("as_of : date entre 2015 et 2100")
    if len(v) <= 10:
        return datetime(d.year, d.month, d.day, tzinfo=UTC) + timedelta(days=1)
    return d if d.tzinfo else d.replace(tzinfo=UTC)


WINDOWS = {"court": (60, 120), "long": (365, 183)}  # jours avant, après : J-60..J+120, ou -1 an..+6 mois (Grafana)


def status(params: dict):
    """Vue d'ensemble : état de chaque tranche, matrice (J-60..J+120 ou -1 an..+6 mois), disponibilité agrégée,
    production 12 mois. as_of : état des messages REMIT connu à cette date (la matrice et les compteurs)."""
    now = datetime.now(UTC)
    midnight = datetime.now(PARIS).replace(hour=0, minute=0, second=0, microsecond=0)
    before, after = WINDOWS.get(params.get("fenetre") or "court") or WINDOWS["court"]
    w0, w1 = midnight - timedelta(days=before), midnight + timedelta(days=after)
    if params.get("du") or params.get("au"):
        # Période libre (sélecteur de temps de Grafana) : du … au …, jours de Paris, « au » inclus.
        try:
            d0, d1 = date.fromisoformat(params["du"]), date.fromisoformat(params["au"])
        except (KeyError, ValueError):
            raise BadRequest("du, au : dates AAAA-MM-JJ attendues") from None
        if not date(2015, 1, 1) <= d0 <= d1 <= date(2100, 1, 1) or (d1 - d0).days > 20 * 366:
            raise BadRequest("du, au : du <= au, entre 2015 et 2100, 20 ans au plus")
        w0 = datetime.combine(d0, datetime.min.time(), PARIS)
        w1 = datetime.combine(d1 + timedelta(days=1), datetime.min.time(), PARIS)
    as_of = _as_of(params)

    all_units = units()
    active = [u for u in all_units if not u["in_service_until"] or u["in_service_until"] > w0]
    segs: dict[str, list] = {}
    # 500 jours de plus pour le début des arrêts en cours ; la matrice et les totaux ne lisent que la fenêtre.
    older: dict[str, list] = {}
    for s in query("SELECT * FROM api.nuclear_segments(%s, %s, %s)", (w0 - timedelta(days=500), w1, as_of or now)):
        older.setdefault(s["eic"], []).append(s)
        if s["e"] > w0:
            segs.setdefault(s["eic"], []).append(s)
    last = query("SELECT api.nuclear_last_hour() AS t")[0]["t"]
    gen = {r["eic"]: r["mw"] for r in query("SELECT * FROM api.nuclear_generation_at(%s)", (last,))} if last else {}

    kinds = outage_kinds(as_of)
    out, change_pts = [], {w0, w1}
    for u in active:
        tl = Timeline(u, segs.get(u["eic"], []))
        avail, seg = tl.at(now)
        in_service = not u["in_service_until"] or u["in_service_until"] > now
        if not in_service:
            continue
        # Prochain arrêt annoncé sous 7 jours (puissance disponible nulle).
        stop = next(((a, sg) for a, _, v, sg in tl.steps(now, now + timedelta(days=7)) if a > now and v <= 0), None) if avail > 0 else None
        state = "off" if avail <= 0 else "reduced" if avail < u["capacity"] - 1 else "on"
        # Remontée par paliers : puissance réduite qui suit immédiatement un arrêt complet. Le type d'arrêt
        # (VP, ASR…) est celui du message de l'arrêt.
        ramp_from = None
        if state == "reduced":
            hist = Timeline(u, older.get(u["eic"], []))
            cur = next((a for a, b, *_ in hist.steps(now - timedelta(days=500), now + timedelta(seconds=1)) if a <= now < b), None)
            if cur:
                v0, s0 = hist.at(cur - timedelta(seconds=1))
                ramp_from = s0 if v0 <= 0 and s0 else None
        steps = tl.steps(w0, w1)
        change_pts |= {a for a, *_ in steps}
        out.append({
            "code": u["code"], "name": u["name"], "site": u["site"], "palier": u["palier"], "eic": u["eic"],
            "capacity": u["capacity"], "available": avail, "available_last": tl.at(last)[0] if last else None,
            "mw_last": gen.get(u["eic"]), "state": state,
            "outage": None if state == "on" else {
                "type": seg["type"] if seg else None, "forced": is_forced(seg),
                "reason": seg["reason"] if seg else None, "remarks": seg["remarks"] if seg else None,
                "since": since_at(u, older.get(u["eic"], []), now), "back": tl.back_at(now), "identifier": seg["identifier"] if seg else None,
                "ramp": ramp_from is not None,
                "ramp_next": next_step(seg) if ramp_from else None,
                **(kinds.get(seg["identifier"], {}) if seg and avail <= 0 else {}),
                **(kinds.get(ramp_from["identifier"], {}) if ramp_from else {}),
            },
            "next_stop": stop and {"start": stop[0], "back": tl.back_at(stop[0]), "forced": is_forced(stop[1]),
                                   **(kinds.get(stop[1]["identifier"], {}) if stop[1] else {})},
            "steps": [[a, b, v, is_forced(sg)] for a, b, v, sg in steps if v < u["capacity"] - 1],
        })

    timelines = [Timeline(u, segs.get(u["eic"], [])) for u in active]
    pts = sorted(change_pts)
    agg = [[t, sum(tl.at(t)[0] for tl in timelines)] for t in pts[:-1]]

    cap = sum(u["capacity"] for u in out)
    in7 = sum(u["capacity"] - u["available"] for u in out
              if u["outage"] and u["outage"]["back"] and u["outage"]["back"] <= now + timedelta(days=7))
    d30 = now + timedelta(days=30)
    production = query("SELECT * FROM api.nuclear_generation(%s, %s, 'day')", (midnight - timedelta(days=365), midnight))
    summary = {
        "units": len(out), "capacity": cap,
        "available": sum(u["available"] for u in out),
        "available_last": sum(u["available_last"] or 0 for u in out) if last else None,
        "mw_last": sum(v for v in gen.values() if v is not None) if last else None,
        "last_hour": last,
        "off": sum(1 for u in out if u["state"] == "off"),
        "off_forced": sum(1 for u in out if u["state"] == "off" and u["outage"]["forced"]),
        "reduced": sum(1 for u in out if u["state"] == "reduced"),
        "back_7d_mw": in7,
        "running": sum(1 for u in out if (u["mw_last"] or 0) > 20) if last else None,
        "available_30d": sum(tl.at(d30)[0] for tl in timelines),
        "kp_30d": (sum(r["mw"] for r in production[-30:]) / len(production[-30:]) / cap) if production and cap else None,
    }
    data = {"summary": summary, "units": out, "availability": agg,
            "production": [[r["time"], r["mw"]] for r in production]}
    return data, {"now": now, "window": [w0, w1], "as_of": as_of, "source": "RTE Data, REMIT"}


def production(params: dict):
    """Production totale du parc ; pas horaire jusqu'à 92 jours, journalier au-delà."""
    t_from, t_to = param_range(params, 365, max_days=366 * 20)
    step = "hour" if t_to - t_from <= timedelta(days=92) else "day"
    rows = query("SELECT * FROM api.nuclear_generation(%s, %s, %s)", (t_from, t_to, step))
    return [[r["time"], r["mw"]] for r in rows], {"step": step, "from": t_from, "to": t_to}


def availability(params: dict):
    """Disponibilité agrégée annoncée, telle que connue à une ou plusieurs dates (as_of=2026-01-01,2026-06-01)."""
    t_from, t_to = param_range(params, 365, max_days=366 * 3)
    dates = [x for x in (params.get("as_of") or "").split(",") if x] or [datetime.now(UTC).isoformat()]
    if len(dates) > 6:
        raise BadRequest("as_of : 6 dates au plus")
    series = []
    for d in dates:
        as_of = _as_of({"as_of": d})  # même règle que la matrice : une date seule = état à la fin de ce jour UTC
        rows = query("SELECT * FROM api.nuclear_availability(%s, %s, %s)", (t_from, t_to, as_of))
        series.append({"as_of": as_of, "points": [[r["time"], r["mw"]] for r in rows]})
    return series, {"from": t_from, "to": t_to}


def unit(params: dict):
    """Une tranche : production, disponibilité annoncée et messages REMIT sur la période."""
    u = find_unit(params)
    t_from, t_to = param_range(params, 365, max_days=366 * 20)  # depuis 2015 jusqu’à J+120 (disponibilité annoncée)
    step = "hour" if t_to - t_from <= timedelta(days=92) else "day"
    gen = query("SELECT * FROM api.unit_generation(%s, %s, %s, %s)", (u["eic"], t_from, t_to, step))
    as_of = _as_of(params) or datetime.now(UTC)
    av = query("SELECT * FROM api.unit_availability(%s, %s, %s, %s)", (u["eic"], t_from, t_to, as_of))
    outages = query("SELECT * FROM api.unit_outages(%s, %s, %s)", (u["eic"], t_from, t_to))
    kinds = outage_kinds()
    for o in outages:
        o.update(kinds.get(o["identifier"], {}))
    grid = query("SELECT day FROM api.nuclear_first_grid() WHERE unit_name = %s", (u["name"],))
    data = {
        "unit": {k: u[k] for k in ("code", "name", "site", "palier", "eic", "capacity", "in_service_from", "in_service_until")}
                | {"first_grid": grid[0]["day"] if grid else None},
        "generation": [[r["time"], r["mw"], r["mw_min"], r["mw_max"]] for r in gen],
        "availability": [[r["time"], r["mw"]] for r in av],
        "outages": outages,
    }
    return data, {"step": step, "from": t_from, "to": t_to, "as_of": as_of}


def visits(params: dict):
    """Arrêts programmés typés d'une tranche (ASR, VP, VDn, VC) depuis 2015, dates de leur dernière version."""
    u = find_unit(params)
    rows = query("SELECT * FROM api.unit_visits(%s) ORDER BY start_date", (u["eic"],))
    return [{k: r[k] for k in ("kind", "planned_days", "identifier")} | {"start": r["start_date"], "end": r["end_date"]}
            for r in rows], {"unit": u["code"]}


def outages(params: dict):
    """Messages REMIT du parc recouvrant la période, toutes versions (rte.unavailabilities_per_production_type,
    table « Unavailabilities » du dashboard Availability timeline) ; 3 ans au plus."""
    t_from, t_to = param_range(params, 60, 20 * 366)
    rows = query("SELECT * FROM rte.unavailabilities_per_production_type('nuclear', %s, %s)", (t_from, t_to))
    codes = {u["name"]: u["code"] for u in units()}
    kinds = outage_kinds()
    out = [{
        "unit": r["unit name"], "code": codes.get(r["unit name"]), "identifier": r["identifier"], "version": r["version"],
        "type": r["type"], "status": r["status"], "creation": r["creation"], "update": r["update"],
        "start": r["start"], "end": r["end"], "available": r["cap"], "capacity": r["installed_capacity"],
        "reason": r["reason"],
        # Remarques : la partie avant le séparateur « -------- » (la suite répète le texte en anglais), 400 car.
        "remarks": (r["remarks"] or "").split("--------")[0].strip()[:400] or None,
        **kinds.get(r["identifier"], {}),
    } for r in rows]
    out.sort(key=lambda m: m["update"], reverse=True)
    return out, {"from": t_from, "to": t_to}


def yearly(params: dict):
    """Disponibilité et production moyennes par jour, regroupées par année (superposition des années). cumulative : TWh
    produits depuis le 1er janvier, jours terminés seulement ; moyenne x durée du jour (23 à 25 h), pour que les heures
    absentes chez RTE ne manquent pas au total."""
    rows = query("SELECT * FROM api.nuclear_daily(%s, %s)", (datetime(2015, 1, 1).date(), (datetime.now(PARIS) + timedelta(days=400)).date()))
    years: dict[int, list] = {}
    cum: dict[int, float] = {}
    today = datetime.now(PARIS).date()
    for r in rows:
        d, total = r["day"], None
        if r["production"] is not None and d < today:
            start, end = (datetime(x.year, x.month, x.day, tzinfo=PARIS).astimezone(UTC) for x in (d, d + timedelta(days=1)))
            total = cum[d.year] = cum.get(d.year, 0.0) + r["production"] * (end - start).total_seconds() / 3600 / 1e6
        years.setdefault(d.year, []).append([d.timetuple().tm_yday, r["available"], r["available_min"], r["production"],
                                             None if total is None else round(total, 3)])
    return [{"year": y, "days": v} for y, v in sorted(years.items())], {
        "columns": ["day_of_year", "available", "available_min", "production", "cumulative"]}


def recent(params: dict):
    """Production horaire de chaque tranche sur les dernières heures publiées (24 à 168 h)."""
    try:
        hours = int(params.get("hours", 24))
    except ValueError:
        raise BadRequest("hours : entier attendu") from None
    if not 6 <= hours <= 168:
        raise BadRequest("hours : de 6 à 168")
    last = query("SELECT api.nuclear_last_hour() AS t")[0]["t"]
    if not last:
        return {"last": None, "units": {}}, {"hours": hours}
    t0 = last - timedelta(hours=hours - 1)
    out: dict[str, list] = {}
    for r in query("SELECT * FROM api.nuclear_generation_recent(%s, %s)", (t0, last + timedelta(hours=1))):
        out.setdefault(r["eic"], []).append([r["time"], r["mw"]])
    return {"from": t0, "last": last, "units": out}, {"hours": hours}


ROUTES = {
    "nuclear/status": status,
    "nuclear/production": production,
    "nuclear/availability": availability,
    "nuclear/unit": unit,
    "nuclear/yearly": yearly,
    "nuclear/recent": recent,
    "nuclear/outages": outages,
    "nuclear/visits": visits,
}
