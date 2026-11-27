"""API en lecture seule d'energy nextgen.

GET /next/api/<endpoint>?<params> -> {"meta": {...}, "data": ...}
Bibliothèque standard + psycopg (déjà utilisé par les collecteurs). Une connexion par thread, rôle energy_api
(EXECUTE sur api.* seulement). Réponses gardées 5 minutes en mémoire.

Connexion : variables libpq habituelles (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSFILE...).
En local, --web sert aussi le front sous /next/ pour travailler sans Apache.
"""
import argparse
import json
import logging
import mimetypes
import threading
import time
from datetime import date, datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import psycopg

import db
import nuclear

log = logging.getLogger("energy-api")
PREFIX = "/next/api/"
CACHE_TTL = 300
CACHE_MAX = 500

ROUTES = {
    "nuclear/status": nuclear.status,
    "nuclear/production": nuclear.production,
    "nuclear/availability": nuclear.availability,
    "nuclear/unit": nuclear.unit,
    "nuclear/yearly": nuclear.yearly,
    "nuclear/recent": nuclear.recent,
}


_cache: dict[str, tuple[float, bytes]] = {}
_cache_lock = threading.Lock()


def to_json(obj):
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    raise TypeError(type(obj).__name__)


class Handler(BaseHTTPRequestHandler):
    server_version = "energy-nextgen"
    web_root: Path | None = None

    def log_message(self, fmt, *args):
        log.info("%s %s", self.address_string(), fmt % args)

    def send(self, status: int, body: bytes, ctype: str, cache: str = "no-store"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def error(self, status: int, message: str):
        self.send(status, json.dumps({"error": message}).encode(), "application/json")

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path.startswith(PREFIX):
            return self.api(url)
        if self.web_root and url.path.startswith("/next"):
            return self.static(url.path[len("/next"):])
        self.error(HTTPStatus.NOT_FOUND, "introuvable")

    def api(self, url):
        name = url.path[len(PREFIX):].strip("/")
        handler = ROUTES.get(name)
        if not handler:
            return self.error(HTTPStatus.NOT_FOUND, f"endpoint inconnu : {name}")
        key = f"{name}?{url.query}"
        now = time.monotonic()
        with _cache_lock:
            hit = _cache.get(key)
        if hit and hit[0] > now:
            return self.send(200, hit[1], "application/json", f"public, max-age={CACHE_TTL}")
        params = {k: v[-1] for k, v in parse_qs(url.query).items()}
        try:
            data, meta = handler(params)
        except db.BadRequest as e:
            return self.error(HTTPStatus.BAD_REQUEST, str(e))
        except psycopg.errors.QueryCanceled:
            return self.error(HTTPStatus.GATEWAY_TIMEOUT, "requête trop longue, réduire la période")
        except psycopg.Error:
            log.exception("base de données")
            db.reset()
            return self.error(HTTPStatus.SERVICE_UNAVAILABLE, "base de données indisponible")
        body = json.dumps({"meta": meta, "data": data}, default=to_json, separators=(",", ":")).encode()
        with _cache_lock:
            if len(_cache) >= CACHE_MAX:
                _cache.clear()
            _cache[key] = (now + CACHE_TTL, body)
        self.send(200, body, "application/json", f"public, max-age={CACHE_TTL}")

    def static(self, path: str):
        """Front local (développement) : /next/<page>/... retombe sur index.html, routage côté client."""
        root = self.web_root
        target = (root / path.lstrip("/")).resolve()
        if not target.is_relative_to(root) or not target.is_file():
            target = root / "index.html"
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self.send(200, target.read_bytes(), ctype)


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--bind", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8090)
    p.add_argument("--web", type=Path, help="sert aussi ce dossier sous /next/ (développement)")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    mimetypes.add_type("application/javascript", ".js")
    Handler.web_root = a.web.resolve() if a.web else None
    srv = ThreadingHTTPServer((a.bind, a.port), Handler)
    srv.daemon_threads = True
    log.info("écoute sur %s:%d", a.bind, a.port)
    srv.serve_forever()


if __name__ == "__main__":
    main()
