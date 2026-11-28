"""Accès base et outils communs aux endpoints."""
import os
import queue
import threading
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import psycopg
from psycopg.rows import dict_row

# Pool borné : le serveur crée un thread par requête, une connexion par thread en ouvrirait une par requête. Six
# connexions au plus (le rôle energy_api en autorise 8) ; au-delà, la requête attend son tour puis renvoie 503.
# ENERGY_POOL : réduit le pool d'une instance de test, qui partage la limite de 8 connexions du rôle avec la prod.
POOL_SIZE = int(os.environ.get("ENERGY_POOL", "6"))
_pool: queue.LifoQueue = queue.LifoQueue()
_slots = threading.BoundedSemaphore(POOL_SIZE)


class BadRequest(ValueError):
    """Paramètre invalide : renvoyé en 400 avec son message."""


class Busy(RuntimeError):
    """Toutes les connexions sont occupées : renvoyé en 503."""


@contextmanager
def connection():
    if not _slots.acquire(timeout=20):
        raise Busy("serveur occupé, réessayer")
    conn = None
    try:
        try:
            conn = _pool.get_nowait()
        except queue.Empty:
            pass
        if conn is None or conn.closed or conn.broken:
            conn = psycopg.connect(autocommit=True, application_name="energy-nextgen", connect_timeout=5)
        yield conn
    except BaseException:
        if conn is not None:
            conn.close()  # état incertain (délai dépassé, coupure) : on ne la remet pas dans le pool
            conn = None
        raise
    finally:
        if conn is not None and not conn.closed:
            _pool.put(conn)
        _slots.release()


def query(sql: str, params=()) -> list[dict]:
    # Une connexion du pool peut être morte (redémarrage de PostgreSQL) : un second essai sur une connexion neuve.
    # Pas pour un délai dépassé (QueryCanceled), qui se reproduirait.
    for attempt in (1, 2):
        try:
            with connection() as conn, conn.cursor(row_factory=dict_row) as cur:
                cur.execute(sql, params)
                return cur.fetchall()
        except psycopg.OperationalError as e:
            if attempt == 2 or isinstance(e, psycopg.errors.QueryCanceled):
                raise


def param_time(params: dict, name: str, default: datetime) -> datetime:
    """Date ISO (2026-11-27 ou 2026-11-27T10:00+01:00) ; sans fuseau, UTC."""
    v = params.get(name)
    if not v:
        return default
    try:
        t = datetime.fromisoformat(v.replace(" ", "+"))  # « +01:00 » non encodé arrive en « 01:00 » précédé d'un espace
    except ValueError:
        raise BadRequest(f"{name} : date ISO attendue") from None
    if not 2000 <= t.year <= 2100:  # évite les débordements de date (0001-01-01 moins un délai)
        raise BadRequest(f"{name} : date hors de 2000-2100")
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def param_range(params: dict, default_days: int, max_days: int | None = None) -> tuple[datetime, datetime]:
    now = datetime.now(UTC)
    t_to = param_time(params, "to", now)
    t_from = param_time(params, "from", t_to - timedelta(days=default_days))
    if t_from >= t_to:
        raise BadRequest("from doit précéder to")
    if max_days and t_to - t_from > timedelta(days=max_days):
        raise BadRequest(f"période limitée à {max_days} jours")
    return t_from, t_to
