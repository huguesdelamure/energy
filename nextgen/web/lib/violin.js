// Violons par catégorie (ex. année d'installation) : densité (noyau gaussien) en miroir, tous les points superposés,
// trait de la moyenne. Survoler un point affiche son détail.
import { lin, responsive, svgEl, yTicks } from "./chart.js";
import * as f from "./fmt.js";

function kde(values, y0, y1, steps = 48) {
  const n = values.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(1, n - 1)) || (y1 - y0) / 20;
  const bw = 1.06 * sd * n ** -0.2; // règle de Silverman
  const [vLo, vHi] = f.extent(values);
  const lo = Math.max(y0, vLo - bw), hi = Math.min(y1, vHi + bw);
  const out = [];
  for (let i = 0; i <= steps; i++) {
    const y = lo + ((hi - lo) * i) / steps;
    let d = 0;
    for (const v of values) d += Math.exp(-0.5 * ((y - v) / bw) ** 2);
    out.push([y, d / (n * bw * Math.sqrt(2 * Math.PI))]);
  }
  return { out, mean };
}

// Décalage pseudo-aléatoire stable (même dessin à chaque rendu).
const jitter = (i) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 - 0.5;

/**
 * groups : [{ key, label, points: [{ y, detail }] }] ; opts : { height = 320, yMin, yMax, yFmt, readout, idle, detailFmt, ariaLabel }
 */
export function violins(container, groups, opts = {}) {
  const { height = 320, yFmt = f.dec1, readout } = opts;
  const all = groups.flatMap((g) => g.points.map((p) => p.y));
  const [aLo, aHi] = f.extent(all, 0);
  const yMin = opts.yMin ?? aLo, yMax = opts.yMax ?? aHi * 1.05;
  const pad = { l: 44, r: 8, t: 10, b: 22 };
  const shapes = groups.map((g) => (g.points.length > 1 ? kde(g.points.map((p) => p.y), yMin, yMax) : null));
  const dmax = Math.max(...shapes.filter(Boolean).flatMap((s) => s.out.map((p) => p[1])), 1e-9);

  return responsive(container, (w) => {
    const band = (w - pad.l - pad.r) / Math.max(1, groups.length);
    const sy = lin(yMin, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": opts.ariaLabel || "" });
    for (const v of yTicks(yMin, yMax, 5)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = yFmt(v);
      svg.append(tx);
    }
    const lstep = Math.ceil(groups.length / Math.max(1, Math.floor((w - pad.l) / 38)));
    const dots = [];
    groups.forEach((g, i) => {
      const cx = pad.l + (i + 0.5) * band, half = band * 0.45;
      const s = shapes[i];
      if (s) {
        const right = s.out.map(([y, d]) => `${(cx + (d / dmax) * half).toFixed(1)},${sy(y).toFixed(1)}`);
        const left = s.out.map(([y, d]) => `${(cx - (d / dmax) * half).toFixed(1)},${sy(y).toFixed(1)}`).reverse();
        svg.append(svgEl("path", { class: "vio", d: `M${right.join("L")}L${left.join("L")}Z` }));
        svg.append(svgEl("line", { class: "vio-mean", x1: cx - half * 0.6, x2: cx + half * 0.6, y1: sy(s.mean), y2: sy(s.mean) }));
      }
      g.points.forEach((p, k) => {
        const x = cx + jitter(k + i * 7919) * half * 0.5, y = sy(p.y);
        svg.append(svgEl("circle", { class: "vio-pt", cx: x.toFixed(1), cy: y.toFixed(1), r: 1.5 }));
        dots.push([x, y, g, p]);
      });
      if (i % lstep === 0) {
        const tx = svgEl("text", { class: "xtick", x: cx, y: height - 6 });
        tx.textContent = g.label;
        svg.append(tx);
      }
    });
    if (readout) {
      const ring = svgEl("circle", { class: "vio-cur", r: 4, visibility: "hidden" });
      const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
      svg.append(ring, hit);
      hit.addEventListener("pointermove", (e) => {
        const r = svg.getBoundingClientRect();
        const x = (e.clientX - r.left) * (w / r.width), y = (e.clientY - r.top) * (height / r.height);
        let best = null, bd = 144; // 12 px au plus
        for (const d of dots) {
          const dd = (d[0] - x) ** 2 + (d[1] - y) ** 2;
          if (dd < bd) { bd = dd; best = d; }
        }
        if (!best) {
          const i = Math.floor((x - pad.l) / band), g = groups[i], s = shapes[i];
          ring.setAttribute("visibility", "hidden");
          readout.innerHTML = g ? `<b>${f.esc(g.label)}</b> ${f.int(g.points.length)} points${s ? `, moyenne <b>${yFmt(s.mean)}</b>` : ""}` : opts.idle || "&nbsp;";
          return;
        }
        ring.setAttribute("cx", best[0]); ring.setAttribute("cy", best[1]); ring.setAttribute("visibility", "visible");
        readout.innerHTML = `<b>${f.esc(best[2].label)}</b> <b>${yFmt(best[3].y)}</b> ${opts.detailFmt ? opts.detailFmt(best[3].detail) : ""}`;
      });
      hit.addEventListener("pointerleave", () => { ring.setAttribute("visibility", "hidden"); readout.innerHTML = opts.idle || "&nbsp;"; });
      readout.innerHTML = opts.idle || "&nbsp;";
    }
    return svg;
  });
}
