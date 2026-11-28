// Barres empilées de variations par unité : hausses au-dessus de zéro, baisses en dessous, une unité par segment
// (séparés par un liseré). Lecture au survol : unités dont la variation dépasse un seuil, de la plus forte à la
// plus faible (comme l'original, qui masque |Δ| <= 5 MW).
import { lin, responsive, svgEl, timeTicks, yTicks } from "./chart.js";
import * as f from "./fmt.js";

/**
 * opts : { steps: [{ t (ms), units: [[name, delta]] }], stepMs = 3600000, height = 260, threshold = 5, readout, idle }
 */
export function deltaBars(container, opts) {
  const { steps, stepMs = 3600000, height = 260, threshold = 5, readout } = opts;
  const ups = steps.map((s) => s.units.reduce((a, [, d]) => a + (d > 0 ? d : 0), 0));
  const downs = steps.map((s) => s.units.reduce((a, [, d]) => a + (d < 0 ? d : 0), 0));
  const hi = Math.max(10, ...ups) * 1.05, lo = Math.min(-10, ...downs) * 1.05;
  const [t0, t1] = f.extent(steps.map((s) => s.t));
  const x0 = t0 - stepMs / 2, x1 = t1 + stepMs / 2;
  const pad = { l: 44, r: 8, t: 8, b: 18 };

  return responsive(container, (w) => {
    const sx = lin(x0, x1, pad.l, w - pad.r);
    const sy = lin(lo, hi, height - pad.b, pad.t);
    const bw = Math.max(1, (sx(x0 + stepMs) - sx(x0)) * 0.8);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": "Variations de production par unité" });
    for (const v of yTicks(lo, hi, 5)) {
      svg.append(svgEl("line", { class: v === 0 ? "zero" : "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = f.int(v);
      svg.append(tx);
    }
    for (const [t, label] of timeTicks(x0, x1, w - pad.l)) {
      const tx = svgEl("text", { x: sx(t) + 3, y: height - 4 });
      tx.textContent = label;
      svg.append(svgEl("line", { class: "grid-l", x1: sx(t), x2: sx(t), y1: height - pad.b, y2: height - pad.b + 4 }), tx);
    }
    const gUp = svgEl("g", { class: "dbar up" }), gDown = svgEl("g", { class: "dbar down" });
    for (const s of steps) {
      const x = sx(s.t) - bw / 2;
      let accU = 0, accD = 0;
      // Plus grosses contributions au plus près de zéro.
      for (const [, d] of s.units.slice().sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))) {
        if (d > 0) {
          gUp.append(svgEl("rect", { x: x.toFixed(1), y: sy(accU + d).toFixed(1), width: bw.toFixed(1), height: Math.max(0.5, sy(accU) - sy(accU + d)).toFixed(1) }));
          accU += d;
        } else if (d < 0) {
          gDown.append(svgEl("rect", { x: x.toFixed(1), y: sy(accD).toFixed(1), width: bw.toFixed(1), height: Math.max(0.5, sy(accD + d) - sy(accD)).toFixed(1) }));
          accD += d;
        }
      }
    }
    svg.append(gUp, gDown);
    if (readout) {
      const cursor = svgEl("rect", { class: "hcur", y: pad.t, height: height - pad.t - pad.b, width: bw, visibility: "hidden" });
      const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
      svg.append(cursor, hit);
      hit.addEventListener("pointermove", (e) => {
        const r = svg.getBoundingClientRect();
        const t = x0 + (((e.clientX - r.left) * (w / r.width) - pad.l) / (w - pad.l - pad.r)) * (x1 - x0);
        let best = 0;
        steps.forEach((s, i) => { if (Math.abs(s.t - t) < Math.abs(steps[best].t - t)) best = i; });
        const s = steps[best];
        cursor.setAttribute("x", sx(s.t) - bw / 2);
        cursor.setAttribute("visibility", "visible");
        const shown = s.units.filter(([, d]) => Math.abs(d) > threshold).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
        const up = s.units.reduce((a, [, d]) => a + (d > 0 ? d : 0), 0), down = s.units.reduce((a, [, d]) => a + (d < 0 ? d : 0), 0);
        readout.innerHTML = `<b>${f.dateTime(s.t)}</b> hausses <b>+${f.int(up)}</b> baisses <b>${f.int(down)}</b> MW${shown.length ? " ; " : ""}${shown
          .slice(0, 12)
          .map(([n, d]) => `${f.esc(n)} <b>${d > 0 ? "+" : ""}${f.int(d)}</b>`)
          .join(" ")}${shown.length > 12 ? ` et ${shown.length - 12} autres` : ""}`;
      });
      hit.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); readout.innerHTML = opts.idle || "&nbsp;"; });
      readout.innerHTML = opts.idle || "&nbsp;";
    }
    return svg;
  });
}
