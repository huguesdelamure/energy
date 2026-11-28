#!/usr/bin/env python3
"""Collecte éCO2mix régional temps réel (RTE, open data ODRÉ) -> raw.eco2mix_region.

    eco2mix_collect.py update [--hours 48]
    eco2mix_collect.py backfill [--days 100]

Jeu eco2mix-regional-tr, API Opendatasoft v2.1, export JSON : toutes les régions en une requête par fenêtre, pas
de 15 minutes, MW. Open data, sans jeton ; quota du portail 50 000 appels par mois et par jeu (un passage horaire en
fait 720).
Le jeu ne garde que le mois en cours et les deux précédents (le 28/11/2026 : depuis le 01/09/2026 00:00 de Paris) :
backfill ne remonte pas plus loin, par fenêtres de 10 jours (environ 11 500 lignes chacune). L'historique
consolidé est un autre jeu (eco2mix-regional-cons-def), non collecté ici.
Le jeu crée d'avance les pas jusqu'à la fin du jour, vides : les lignes sans aucune valeur sont ignorées.
Pompage et batteries arrivent en texte (« -2 ») : convertis en nombre.
Journal : raw.fetch_log (dataset ECO2MIX_REG, une ligne par jour de passage).
"""

import argparse
import json
import logging
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta

import psycopg

DSN = "dbname=energy"
EXPORT = "https://odre.opendatasoft.com/api/explore/v2.1/catalog/datasets/eco2mix-regional-tr/exports/json"
FIELDS = ("consommation", "thermique", "nucleaire", "eolien", "solaire", "hydraulique", "pompage", "bioenergies",
          "ech_physiques", "stockage_batterie", "destockage_batterie")
REGIONS = 12  # régions métropolitaines hors Corse publiées par le jeu
BACKFILL_STEP = 240  # heures par requête de backfill

log = logging.getLogger("eco2mix")


def fetch(where: str) -> list[dict]:
    q = urllib.parse.urlencode({"where": where, "order_by": "date_heure"})
    req = urllib.request.Request(f"{EXPORT}?{q}", headers={"User-Agent": "energy-collector/1.0"})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            body = e.read().decode(errors="replace")[:300]
            if e.code in (429, 500, 502, 503, 504):
                log.warning("HTTP %s, nouvel essai", e.code)
                time.sleep(30 * (attempt + 1))
                continue
            raise RuntimeError(f"HTTP {e.code}: {body}") from None
        except OSError as e:
            log.warning("réseau: %s", e)
            time.sleep(30 * (attempt + 1))
    raise RuntimeError("ODRÉ indisponible après 5 essais")


def number(v):
    if v is None or v == "":
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None  # « nan », « inf » : un NaN en base rendrait le JSON de l'API invalide


def rows_of(records: list[dict]) -> list[tuple]:
    """Lignes (region_code, time, region, champs...) ; pas vides (créés d'avance) ignorés."""
    out = []
    for r in records:
        vals = [number(r.get(f)) for f in FIELDS]
        if r.get("code_insee_region") and r.get("date_heure") and any(v is not None for v in vals):
            out.append((r["code_insee_region"], r["date_heure"], r.get("libelle_region"), *vals))
    return out


def store(conn, rows: list[tuple]) -> int:
    cols = ", ".join(FIELDS)
    sets = ", ".join(f"{f} = EXCLUDED.{f}" for f in ("region", *FIELDS))
    with conn.cursor() as cur:
        cur.executemany(
            f"INSERT INTO raw.eco2mix_region (region_code, time, region, {cols}) "
            f"VALUES (%s, %s, %s, {', '.join(['%s'] * len(FIELDS))}) "
            f"ON CONFLICT (region_code, time) DO UPDATE SET {sets}, updated = now()", rows)
    return len(rows)


def log_fetch(conn, rows, status, detail=None):
    day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO raw.fetch_log (dataset, key, period, rows, status, detail) "
            "VALUES ('ECO2MIX_REG', 'FR', tstzrange(%s, %s), %s, %s, %s) "
            "ON CONFLICT (dataset, key, period) DO UPDATE SET fetched_at = now(), rows = EXCLUDED.rows, "
            "status = EXCLUDED.status, detail = EXCLUDED.detail", (day, day + timedelta(days=1), rows, status, detail))


def run(conn, where: str) -> int:
    try:
        rows = rows_of(fetch(where))
        regions = {r[0] for r in rows}
        if len(regions) < REGIONS:
            # Nouvelle-Aquitaine (75) absente du jeu depuis le 21/09/2026 (constaté le 28/11/2026).
            log.warning("%d régions seulement : %s", len(regions), " ".join(sorted(regions)))
        n = store(conn, rows)
        log_fetch(conn, n, "ok" if n else "empty", None if len(regions) >= REGIONS else f"{len(regions)} régions")
        conn.commit()
        last = max((r[1] for r in rows), default=None)
        log.info("%s : %d lignes, %d régions, dernier pas %s", where, n, len(regions), last)
        return n
    except Exception as e:
        conn.rollback()
        log_fetch(conn, None, "error", str(e)[:1000])
        conn.commit()
        log.error("%s : %s", where, e)
        return -1


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    u = sub.add_parser("update")
    u.add_argument("--hours", type=int, default=48)
    b = sub.add_parser("backfill")
    b.add_argument("--days", type=int, default=100, help="profondeur, bornée par ce que le jeu garde (environ 90 j)")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s", stream=sys.stdout)

    with psycopg.connect(DSN) as conn:
        if args.cmd == "update":
            ok = run(conn, f"date_heure >= now(hours=-{args.hours})") >= 0
        else:
            ok = True
            for start in range(args.days * 24, 0, -BACKFILL_STEP):
                end = start - BACKFILL_STEP
                where = f"date_heure >= now(hours=-{start})" + (f" AND date_heure < now(hours=-{end})" if end > 0 else "")
                ok &= run(conn, where) >= 0
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
