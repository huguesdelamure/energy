// Régression locale (LOESS, voisinage = bandwidth x n points, noyau tricube, 2 itérations robustes), comme le
// lissage optionnel des histogrammes du dashboard Grafana (bandwidth 0,1). points : [[x, y]] triés par x.
export function loess(points, bandwidth = 0.1) {
  const n = points.length;
  if (n < 3) return points;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const k = Math.max(2, Math.floor(bandwidth * n));
  let robust = new Array(n).fill(1);
  let fit = ys.slice();
  for (let iter = 0; iter < 3; iter++) {
    let lo = 0;
    for (let i = 0; i < n; i++) {
      // Fenêtre des k plus proches voisins, glissée vers la droite tant qu'elle se rapproche de x_i.
      while (lo + k < n && xs[lo + k] - xs[i] < xs[i] - xs[lo]) lo++;
      const hi = lo + k - 1;
      const d = Math.max(xs[i] - xs[lo], xs[hi] - xs[i]) || 1;
      let W = 0, X = 0, Y = 0, XY = 0, X2 = 0;
      for (let j = lo; j <= hi; j++) {
        const u = Math.abs(xs[j] - xs[i]) / d;
        const w = (u >= 1 ? 0 : (1 - u ** 3) ** 3) * robust[j];
        W += w; X += w * xs[j]; Y += w * ys[j]; XY += w * xs[j] * ys[j]; X2 += w * xs[j] * xs[j];
      }
      if (!W) { fit[i] = ys[i]; continue; }
      const mx = X / W, my = Y / W, vx = X2 / W - mx * mx;
      const b = vx > 1e-12 ? (XY / W - mx * my) / vx : 0;
      fit[i] = my + b * (xs[i] - mx);
    }
    if (iter === 2) break;
    const res = ys.map((y, i) => Math.abs(y - fit[i]));
    const med = res.slice().sort((a, b) => a - b)[Math.floor(n / 2)];
    if (med < 1e-12) break;
    robust = res.map((r) => { const u = r / (6 * med); return u >= 1 ? 1e-12 : (1 - u * u) ** 2; });
  }
  return xs.map((x, i) => [x, Math.max(0, fit[i])]);
}
