"""API en lecture seule d'energy nextgen.

GET /api/<endpoint>?<params> -> {"meta": {...}, "data": ...}
Bibliothèque standard + psycopg (déjà utilisé par les collecteurs). Pool de 6 connexions, rôle energy_api
(EXECUTE sur api.* et les fonctions Grafana). Réponses gardées 5 minutes en mémoire (LRU borné en octets).

Connexion : variables libpq habituelles (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSFILE...).
En local, --web sert aussi le front sous / pour travailler sans Apache.
"""
import argparse
from collections import OrderedDict
import json
import logging
import mimetypes
import threading
import time
from datetime import date, datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

import psycopg

import db
import eco2mix
import europe
import flows
import hydro
import maps
import nuclear
import offshore
import prices
import renewables
import thermal
import units
import world

log = logging.getLogger("energy-api")
PREFIX = "/api/"
CACHE_TTL = 300
CACHE_BYTES = 96 * 1024 * 1024  # LRU borné en octets (clés comprises) : tient dans MemoryMax du service
ERROR_TTL = 15  # 500 et 504 gardés brièvement : les requêtes identiques en attente ne rejouent pas une requête qui échoue
# Même politique que deploy/apache/energy.conf, appliquée au front local pour que les tests la vérifient.
CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
MAX_QUERY = 2048  # les URL du front font moins de 1 Ko ; au-delà, refus (clés de cache géantes)

# Chaque module déclare ses routes ; un nom en double est une erreur de développement.
ROUTES: dict = {}
for _m in (nuclear, units, europe, prices, flows, world, renewables, maps, hydro, thermal, offshore, eco2mix):
    assert not ROUTES.keys() & _m.ROUTES.keys(), _m.__name__
    ROUTES.update(_m.ROUTES)


_cache: OrderedDict[str, tuple[float, int, bytes]] = OrderedDict()  # clé -> (expiration, statut, corps)
_cache_size = 0
_cache_puts = 0
_cache_lock = threading.Lock()
# Une seule exécution par clé froide : les requêtes identiques simultanées attendent la première (expiration du
# cache avec plusieurs visiteurs) au lieu de saturer le pool de connexions.
_inflight: dict[str, threading.Lock] = {}


def cache_get(key: str, now: float) -> tuple[float, int, bytes] | None:
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            _cache.move_to_end(key)
            return hit
    return None


def cache_put(key: str, now: float, status: int, body: bytes, ttl: float):
    global _cache_size, _cache_puts
    with _cache_lock:
        old = _cache.pop(key, None)
        if old:
            _cache_size -= len(key) + len(old[2])
        _cache[key] = (now + ttl, status, body)
        _cache_size += len(key) + len(body)
        _cache_puts += 1
        if _cache_puts % 256 == 0:  # purge des entrées expirées, que l'ordre LRU ne fait pas sortir d'elles-mêmes
            for k in [k for k, v in _cache.items() if v[0] <= now]:
                _cache_size -= len(k) + len(_cache.pop(k)[2])
        while _cache_size > CACHE_BYTES and _cache:
            k, (_, _, b) = _cache.popitem(last=False)
            _cache_size -= len(k) + len(b)


def to_json(obj):
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    raise TypeError(type(obj).__name__)


class Handler(BaseHTTPRequestHandler):
    server_version = "energy-nextgen"
    timeout = 60  # client muet : le thread est libéré
    web_root: Path | None = None
    static_root: Path | None = None

    def log_message(self, fmt, *args):
        log.info("%s %s", self.address_string(), fmt % args)

    def send(self, status: int, body: bytes, ctype: str, cache: str = "no-store", csp: bool = False):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("X-Content-Type-Options", "nosniff")
        if csp:
            self.send_header("Content-Security-Policy", CSP)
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
        if self.static_root and url.path.startswith("/static/"):
            return self.static_file(url.path[len("/static/"):])
        if self.web_root:
            return self.static(url.path)
        self.error(HTTPStatus.NOT_FOUND, "introuvable")

    def api(self, url):
        name = url.path[len(PREFIX):].strip("/")
        handler = ROUTES.get(name)
        if not handler:
            return self.error(HTTPStatus.NOT_FOUND, f"endpoint inconnu : {name}")
        if len(url.query) > MAX_QUERY:
            return self.error(HTTPStatus.BAD_REQUEST, "paramètres trop longs")
        params = {k: v[-1] for k, v in parse_qs(url.query).items()}
        key = f"{name}?{urlencode(sorted(params.items()))}"  # clé normalisée : l'ordre des paramètres ne compte pas
        if not (hit := cache_get(key, time.monotonic())):
            with _cache_lock:
                lock = _inflight.setdefault(key, threading.Lock())
            with lock:
                try:
                    if not (hit := cache_get(key, time.monotonic())):
                        status, body = self.run(handler, params, key)
                        if status in (200, 500, 504):
                            cache_put(key, time.monotonic(), status, body, CACHE_TTL if status == 200 else ERROR_TTL)
                        hit = (time.monotonic() + CACHE_TTL, status, body)
                finally:
                    # Les requêtes en attente sur ce verrou relisent le cache en le prenant ; les suivantes repartent à neuf.
                    with _cache_lock:
                        if _inflight.get(key) is lock:
                            del _inflight[key]
        expires, status, body = hit
        cache = f"public, max-age={max(0, int(expires - time.monotonic()))}" if status == 200 else "no-store"
        self.send(status, body, "application/json", cache)

    @staticmethod
    def run(handler, params: dict, key: str) -> tuple[int, bytes]:
        def err(status, message):
            return status, json.dumps({"error": message}).encode()
        try:
            data, meta = handler(params)
        except db.BadRequest as e:
            return err(HTTPStatus.BAD_REQUEST, str(e))
        except db.Busy as e:
            return err(HTTPStatus.SERVICE_UNAVAILABLE, str(e))
        except psycopg.errors.QueryCanceled:
            return err(HTTPStatus.GATEWAY_TIMEOUT, "requête trop longue, réduire la période")
        except psycopg.OperationalError:
            log.exception("base de données : %s", key)
            return err(HTTPStatus.SERVICE_UNAVAILABLE, "base de données indisponible")
        except Exception:
            log.exception("erreur interne : %s", key)
            return err(HTTPStatus.INTERNAL_SERVER_ERROR, "erreur interne")
        return 200, json.dumps({"meta": meta, "data": data}, default=to_json, separators=(",", ":")).encode()

    def static_file(self, path: str):
        """Fichiers des cartes (développement) : en prod, Apache sert /static/ depuis /srv/energy/static."""
        target = (self.static_root / path).resolve()
        if not target.is_relative_to(self.static_root) or not target.is_file():
            return self.error(HTTPStatus.NOT_FOUND, "introuvable")
        self.send(200, target.read_bytes(), mimetypes.guess_type(target.name)[0] or "application/octet-stream")

    def static(self, path: str):
        """Front local (développement) : /<page>/... retombe sur index.html, routage côté client."""
        root = self.web_root
        target = (root / path.lstrip("/")).resolve()
        if not target.is_relative_to(root) or not target.is_file():
            target = root / "index.html"
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        self.send(200, target.read_bytes(), ctype, csp=True)


def main():
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--bind", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8090)
    p.add_argument("--web", type=Path, help="sert aussi ce dossier sous / (développement)")
    p.add_argument("--static", type=Path, help="sert aussi ce dossier sous /static/ (développement, cartes)")
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    mimetypes.add_type("application/javascript", ".js")
    Handler.web_root = a.web.resolve() if a.web else None
    Handler.static_root = a.static.resolve() if a.static else None
    ThreadingHTTPServer.request_queue_size = 128  # 5 par défaut : un pic de visiteurs serait refusé
    srv = ThreadingHTTPServer((a.bind, a.port), Handler)
    srv.daemon_threads = True
    log.info("écoute sur %s:%d", a.bind, a.port)
    srv.serve_forever()


if __name__ == "__main__":
    main()
