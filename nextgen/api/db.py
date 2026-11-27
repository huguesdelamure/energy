"""Accès base et outils communs aux endpoints."""
import threading
from datetime import UTC, datetime, timedelta

import psycopg
from psycopg.rows import dict_row

_local = threading.local()


class BadRequest(ValueError):
    """Paramètre invalide : renvoyé en 400 avec son message."""


def connection() -> psycopg.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None or conn.closed or conn.broken:
        conn = psycopg.connect(autocommit=True, application_name="energy-nextgen")
        _local.conn = conn
    return conn


def reset():
    _local.conn = None


def query(sql: str, params=()) -> list[dict]:
    with connection().cursor(row_factory=dict_row) as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def param_time(params: dict, name: str, default: datetime) -> datetime:
    """Date ISO (2026-11-27 ou 2026-11-27T10:00+01:00) ; sans fuseau, UTC."""
    v = params.get(name)
    if not v:
        return default
    try:
        t = datetime.fromisoformat(v)
    except ValueError:
        raise BadRequest(f"{name} : date ISO attendue") from None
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
