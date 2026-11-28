"""Fond de carte Europe pour nextgen : Natural Earth 50m, projection orthographique centrée 15°E 52°N,
simplifié (Douglas-Peucker) et arrondi. Sortie : web/data/europe.json {w, h, countries: {A2: path}}.
Doit rester aligné avec project() de web/lib/geo.js (mêmes constantes)."""
import json, math, sys
L0, P0 = math.radians(15), math.radians(52)
W = 1000          # largeur du viewBox
X0, X1, Y0, Y1 = -0.43, 0.40, -0.30, 0.37   # emprise en coordonnées orthographiques (rayon 1)
K = W / (X1 - X0)
H = round((Y1 - Y0) * K)

def proj(lon, lat):
    l, p = math.radians(lon) - L0, math.radians(lat)
    x = math.cos(p) * math.sin(l)
    y = math.cos(P0) * math.sin(p) - math.sin(P0) * math.cos(p) * math.cos(l)
    return ((x - X0) * K, (Y1 - y) * K)

def dp(pts, tol):
    if len(pts) < 3: return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1; n = math.hypot(dx, dy) or 1e-9
    imax, dmax = 0, 0
    for i in range(1, len(pts) - 1):
        d = abs(dy * (pts[i][0] - x1) - dx * (pts[i][1] - y1)) / n
        if d > dmax: imax, dmax = i, d
    if dmax <= tol: return [pts[0], pts[-1]]
    return dp(pts[:imax + 1], tol)[:-1] + dp(pts[imax:], tol)

src = json.load(open(sys.argv[1]))
out = {}
for f in src["features"]:
    p = f["properties"]
    code = p.get("ISO_A2_EH") or p.get("ISO_A2")
    if code in (None, "-99"): code = p.get("ADM0_A3")
    if p.get("CONTINENT") not in ("Europe", "Asia", "Africa"): continue
    g = f["geometry"]
    polys = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
    d = []
    for poly in polys:
        ring = poly[0]
        if not any(-25 < lon < 45 and 30 < lat < 75 for lon, lat in ring): continue
        pts = [proj(lon, lat) for lon, lat in ring]
        if all(x < -50 or x > W + 50 or y < -50 or y > H + 50 for x, y in pts): continue
        # Anneau fermé : premier = dernier point, on simplifie chaque moitié séparément.
        m = len(pts) // 2
        pts = dp(pts[:m + 1], 0.7)[:-1] + dp(pts[m:], 0.7)
        if len(pts) < 4: continue
        # Ignore les îlots minuscules
        xs, ys = [q[0] for q in pts], [q[1] for q in pts]
        if (max(xs) - min(xs)) * (max(ys) - min(ys)) < 6: continue
        d.append("M" + "L".join(f"{x:.0f},{y:.0f}" for x, y in pts) + "Z")
    if d: out[code] = "".join(d)
json.dump({"w": W, "h": H, "countries": out}, open(sys.argv[2], "w"), separators=(",", ":"))
print(len(out), "pays", W, H)
