"""python3 tests/test_grafana_filter.py : le filtre accepte les requêtes des dashboards et refuse tout SQL libre."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "grafana-filter"))
import filter as f

T = f.Templates()
T.sql = [f.compile_template(s) for s in (
    "select * from a.b(ARRAY[$units], '$bw', $__timeFrom(), $n)", "select * from a.c('${unit:value}')")]
T.other = [{"refId": "A", "source": "inline", "data": "x,y", "url": "", "datasource": {"uid": "inf"}}]


def sql(s):
    return T.rebuild({"refId": "A", "rawSql": s, "datasource": {"uid": "autre"}, "RawSql": "select 1"})


for s in ("select * from a.b(ARRAY['x','y''z'], '1 day', $__timeFrom(), 12.5)",
          "select * from a.b(ARRAY[], '', $__timeFrom(), true)", "select * from a.c('it''s')"):
    q = sql(s)
    assert q and q["datasource"] == f.SQL_DS and "RawSql" not in q, s
for s in ("select 1", "select pg_sleep(10)", "select * from a.c('x') --", "select * from a.c('x'); select 1",
          "select * from a.c('x' || pg_sleep(1) || 'y')", "select * from a.c('$__timeFrom()')", "select * from a.c('\\')",
          "select * from a.c('''), pg_sleep(1), ''')x", "select * from a.b(ARRAY[pg_sleep(1)], '', $__timeFrom(), 1)",
          "select * from a.b(ARRAY[(select 1)], '', $__timeFrom(), 1)", "select * from a.b(ARRAY['x'], ''', $__timeFrom(), 1)",
          "select * from a.b(ARRAY[$units], '', $__timeFrom(), 1)", "select * from a.c('x')\n", "SELECT * from a.c('x')"):
    assert sql(s) is None, s
assert T.rebuild({"refId": "A", "data": "x,y", "url": "http://x", "source": "url", "datasource": {"uid": "inf"}})["source"] == "inline"
assert T.rebuild({"refId": "A", "data": "z", "datasource": {"uid": "inf"}}) is None
assert T.rebuild({"refId": "A", "type": "sql", "expression": "select 1", "datasource": {"uid": "__expr__"}}) is None
f.TEMPLATES = T
ok = {"refId": "A", "rawSql": "select * from a.c('x')"}
assert f.check({"queries": [ok], "from": "now-1h", "to": "1764000000000"})
for body in ([], {}, {"queries": []}, {"queries": [ok, {"refId": "B", "rawSql": "select 1"}]}, {"queries": [ok], "from": "'"},
             {"queries": [ok] * 21}, {"queries": [None]}):
    assert f.check(body) is None, body
print("ok")
