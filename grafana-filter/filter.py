#!/usr/bin/env python3
"""Filtre de /api/ds/query devant Grafana : seules passent les requêtes des dashboards enregistrés.

Grafana laisse un visiteur anonyme envoyer n'importe quel SQL à la source de données. Ici, chaque requête SQL doit
correspondre à celle d'un dashboard, variables remplacées par des littéraux simples ; elle est reconstruite champ par
champ avant d'être transmise. Les requêtes sans SQL (CSV en ligne d'Infinity) sont remplacées par celle du dashboard.
Un administrateur Grafana connecté n'est pas filtré. Modèles relus si une requête ne correspond à rien (1 fois/min).
"""

import argparse
import json
import re
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

GRAFANA = "http://127.0.0.1:3000"
SQL_DS = {"type": "grafana-postgresql-datasource", "uid": "energy-pg"}
MAX_BODY = 256 * 1024
MAX_QUERIES = 20
RELOAD_AFTER = 60
FORWARDED = ("Host", "Origin", "Cookie", "User-Agent", "X-Forwarded-For", "X-Forwarded-Host", "X-Grafana-Org-Id",
             "X-Dashboard-Uid", "X-Panel-Id")

# Littéraux : ni $ (macros Grafana, développées côté serveur) ni antislash.
INSIDE = r"(?:[^'$\\\x00]|'')*"
LITERAL = rf"(?:'{INSIDE}'|-?[0-9]+(?:\.[0-9]+)?|true|false|null)"
LIST = rf"(?:{LITERAL}(?:\s*,\s*{LITERAL})*)?"
VARIABLE = re.compile(r"\$(?!__)\w+|\$\{(?!__)\w+(?:[.:][^}]*)?\}|\[\[\w+\]\]")
TIME = re.compile(r"now[-+/0-9a-zA-Z]{0,30}|-?[0-9]{1,16}|[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{5,18}Z")
REF = re.compile(r"[\w .:-]{1,100}")


def compile_template(sql):
    """Requête de dashboard -> expression régulière ; une variable entre apostrophes n'y accepte que du texte."""
    out, pos, quoted = [], 0, False
    for m in VARIABLE.finditer(sql):
        fixed = sql[pos:m.start()]
        quoted ^= fixed.count("'") % 2 == 1
        out += [re.escape(fixed), INSIDE if quoted else LIST]
        pos = m.end()
    return re.compile("".join(out) + re.escape(sql[pos:]))


def collect(node, sql, other):
    """Requêtes d'un dashboard : panels, variables et annotations."""
    if isinstance(node, list):
        for x in node:
            collect(x, sql, other)
    elif isinstance(node, dict):
        for key in ("rawSql", "rawQuery", "query", "definition"):
            v = node.get(key)
            if isinstance(v, str) and re.match(r"\s*select\s", v, re.I):
                sql.add(v)
        ds = node.get("datasource")
        if "refId" in node and isinstance(ds, dict) and ds.get("type") == "yesoreyeram-infinity-datasource":
            if node.get("source") == "inline":
                other.append(node)
        for x in node.values():
            collect(x, sql, other)


class Templates:
    def __init__(self):
        self.lock = threading.Lock()
        self.loaded = 0.0
        self.sql, self.other = [], []

    def refresh(self):
        with self.lock:
            if time.monotonic() - self.loaded < RELOAD_AFTER and self.sql:
                return
            sql, other = set(), []
            for d in get_json("/api/search?type=dash-db&limit=1000"):
                collect(get_json(f"/api/dashboards/uid/{d['uid']}")["dashboard"], sql, other)
            self.sql, self.other = [compile_template(s) for s in sorted(sql)], other
            self.loaded = time.monotonic()
            print(f"modèles : {len(self.sql)} SQL, {len(self.other)} Infinity", flush=True)

    def rebuild(self, q):
        """Requête reconstruite, ou None si elle ne vient d'aucun dashboard."""
        if not isinstance(q, dict) or not REF.fullmatch(str(q.get("refId", ""))):
            return None
        keep = {"refId": q["refId"]}
        for key in ("intervalMs", "maxDataPoints"):
            if type(q.get(key)) in (int, float):
                keep[key] = q[key]
        raw = q.get("rawSql")
        if isinstance(raw, str):
            if raw == "" or any(t.fullmatch(raw) for t in self.sql):  # vide : panel sans requête
                fmt = q.get("format") if q.get("format") in ("table", "time_series") else "table"
                return keep | {"datasource": SQL_DS, "rawSql": raw, "format": fmt}
            return None
        ds = q.get("datasource")
        for saved in self.other:
            if isinstance(ds, dict) and ds.get("uid") == saved["datasource"]["uid"] and q.get("data") == saved.get("data"):
                return saved | keep
        return None


def get_json(path, headers=None):
    with urllib.request.urlopen(urllib.request.Request(GRAFANA + path, headers=headers or {}), timeout=10) as r:
        return json.load(r)


def is_admin(cookie):
    if not cookie or "grafana_session=" not in cookie:
        return False
    try:
        return get_json("/api/user", {"Cookie": cookie}).get("isGrafanaAdmin") is True
    except (OSError, ValueError, AttributeError):
        return False


TEMPLATES = Templates()


def check(body):
    """Corps filtré, ou None."""
    queries = body.get("queries") if isinstance(body, dict) else None
    if not isinstance(queries, list) or not 1 <= len(queries) <= MAX_QUERIES:
        return None
    out = {"queries": [TEMPLATES.rebuild(q) for q in queries]}
    if None in out["queries"]:
        return None
    for key in ("from", "to"):
        if key in body:
            if not TIME.fullmatch(str(body[key])):
                return None
            out[key] = str(body[key])
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 20

    def answer(self, status, body, ctype="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def refuse(self, status, message):
        self.answer(status, json.dumps({"message": message}).encode())

    def do_POST(self):
        if self.path.split("?")[0] != "/api/ds/query":
            return self.refuse(404, "Not found")
        length = self.headers.get("Content-Length", "")
        if self.headers.get("Transfer-Encoding") or not length.isdecimal() or int(length) > MAX_BODY:
            return self.refuse(413, "Requête trop grande ou sans longueur")
        raw = self.rfile.read(int(length))
        try:
            body = json.loads(raw)
        except (ValueError, RecursionError):
            return self.refuse(400, "JSON invalide")
        try:
            if is_admin(self.headers.get("Cookie")):
                payload = raw
            else:
                clean = check(body) if TEMPLATES.sql else None
                if clean is None:
                    TEMPLATES.refresh()
                    clean = check(body)
                if clean is None:
                    print("refusée :", repr(raw[:300]), flush=True)
                    return self.refuse(403, "Requête absente des dashboards")
                payload = json.dumps(clean).encode()
        except (OSError, ValueError, KeyError):
            return self.refuse(503, "Grafana indisponible")
        headers = {h: self.headers[h] for h in FORWARDED if self.headers.get(h)}
        req = urllib.request.Request(GRAFANA + "/api/ds/query", payload, headers | {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                status, data, ctype = r.status, r.read(), r.headers.get("Content-Type", "application/json")
        except urllib.error.HTTPError as e:
            status, data, ctype = e.code, e.read(), e.headers.get("Content-Type", "application/json")
        except OSError:
            return self.refuse(502, "Grafana indisponible")
        self.answer(status, data, ctype)

    def log_message(self, *args):
        pass  # Apache journalise déjà


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8092)
    Server(("127.0.0.1", ap.parse_args().port), Handler).serve_forever()
