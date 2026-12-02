#!/bin/sh
# Construit le plugin hokkos-deckgl-grafana à déployer, depuis la copie d'origine
# (Apache 2.0, récupérée sur energygraph.info le 2026-11-17, sha256 vérifiés contre son MANIFEST).
# Modifications : les ressources des hôtes de l'auteur (hors service) sont servies
# par notre site, sous /static/ et /tiles/ ; la lecture (bouton play) ignore l'heure
# qu'elle publie elle-même (Grafana 13 ne marque plus l'origine de l'événement et
# la carte se mettait en pause dès la première seconde) ; version 1.0.0-mgmt0.1 pour
# invalider le cache des navigateurs.
set -eu
cd "$(dirname "$0")"
src=hokkos-deckgl-grafana-1.0.0-original
out=build/hokkos-deckgl-grafana
rm -rf build && mkdir -p build && cp -R "$src" "$out"
rm "$out/MANIFEST.txt"   # signature privée liée au domaine d'origine : le plugin est chargé en non signé
for f in "$out"/*.js; do
  sed -i.tmp \
    -e 's#https://r2\.energygraph\.info/#/static/#g' \
    -e 's#https://static\.energygraph\.info/#/static/#g' \
    -e 's#https://map\.energygraph\.info/#/tiles/#g' "$f"
  rm "$f.tmp"
done
python3 - "$out" <<'PY'
import sys
from pathlib import Path
out = Path(sys.argv[1])
patches = [
    ("module.js",
     'd(this,"publishTime",(()=>{this.eventBus.publish(new o.DataHoverEvent({point:{time:1e3*this.globalTime.unix()}}))}))',
     'd(this,"publishTime",(()=>{this.selfTime=1e3*this.globalTime.unix(),this.eventBus.publish(new o.DataHoverEvent({point:{time:this.selfTime}}))}))'),
    ("module.js", 'const e=t.payload.point.time;var n;e&&(', 'const e=t.payload.point.time;var n;e&&e!==this.selfTime&&('),
    ("plugin.json", '"version": "1.0.0"', '"version": "1.0.0-mgmt0.1"'),
]
for name, old, new in patches:
    f = out / name
    s = f.read_text()
    assert s.count(old) == 1, (name, old)
    f.write_text(s.replace(old, new))
PY
cat >> "$out/README.md" <<'NOTE'

---
Modified copy: URLs of the original author's hosts (r2/static/map.energygraph.info) were
replaced with relative paths (/static/, /tiles/). The play clock ignores the hover event it
publishes itself (on Grafana 13 it paused after one tick). Version set to 1.0.0-mgmt0.1.
NOTE
! grep -lE 'https?://[a-z0-9.]*energygraph\.info' "$out"/*.js
