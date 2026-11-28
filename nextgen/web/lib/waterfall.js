// Cascade (waterfall) : chaque catégorie part du cumul des précédentes. Hausse et baisse en deux teintes, valeurs
// écrites sur les barres (l'identité ne repose pas sur la couleur seule).
import { lin, responsive, svgEl, yTicks } from "./chart.js";
import * as f from "./fmt.js";

/**
 * steps : [{ label, delta, shown, note }] — delta fait avancer la cascade ; shown est la valeur affichée (par défaut
 * delta) ; note complète la lecture (ex. « plus d'import »).
 * opts : { height = 300, unit = "TWh", fmt, readout, idle, ariaLabel }
 */
export function waterfall(container, steps, opts = {}) {
  const { height = 300, unit = "TWh", readout } = opts;
  const fmt = opts.fmt ?? ((v) => (v > 0 ? "+" : "") + f.dec1(v));
  let acc = 0;
  const bars = steps.map((s) => {
    const b = { ...s, from: acc, to: acc + s.delta };
    acc = b.to;
    return b;
  });
  const ends = bars.flatMap((b) => [b.from, b.to]).concat(0);
  let [lo, hi] = f.extent(ends);
  const span = hi - lo || 1;
  lo -= span * 0.08; hi += span * 0.12;
  const pad0 = { l: 46, r: 10, t: 10 };

  const show = (b) => {
    if (!readout) return;
    readout.innerHTML = b
      ? `<b>${f.esc(b.label)}</b> ${b.note ? `${f.esc(b.note)} ` : ""}<b>${fmt(b.shown ?? b.delta)} ${unit}</b> cumul ${f.dec1(b.from)} → <b>${f.dec1(b.to)} ${unit}</b>`
      : opts.idle || "&nbsp;";
  };

  return responsive(container, (w) => {
    const n = bars.length;
    const band = (w - pad0.l - pad0.r) / Math.max(1, n);
    const narrow = band < 72; // libellés inclinés, sans note, quand la colonne est étroite
    const pad = { ...pad0, b: narrow ? 78 : 40 };
    const sy = lin(lo, hi, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": opts.ariaLabel || "" });
    for (const v of yTicks(lo, hi, 5)) {
      svg.append(svgEl("line", { class: v === 0 ? "zero" : "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = f.int(v);
      svg.append(tx);
    }
    const yt = svgEl("text", { class: "axt", x: 2, y: pad.t + 2, style: "text-anchor: start" }); // style : .axt aligne à droite
    yt.textContent = unit;
    svg.append(yt);
    bars.forEach((b, i) => {
      const x = pad.l + i * band + band * 0.15, bw = band * 0.7;
      const y0 = sy(Math.max(b.from, b.to)), y1 = sy(Math.min(b.from, b.to));
      const r = svgEl("rect", { class: `wf ${b.delta >= 0 ? "up" : "down"}`, x: x.toFixed(1), y: y0.toFixed(1), width: bw.toFixed(1), height: Math.max(1, y1 - y0).toFixed(1) });
      const hit = svgEl("rect", { x: pad.l + i * band, y: pad.t, width: band, height: height - pad.b - pad.t, fill: "transparent" });
      hit.addEventListener("pointerenter", () => show(b));
      if (i < n - 1) svg.append(svgEl("line", { class: "wf-link", x1: x + bw, x2: x + band, y1: sy(b.to), y2: sy(b.to) }));
      const val = svgEl("text", { class: "wf-val", x: (x + bw / 2).toFixed(1), y: (b.delta >= 0 ? y0 - 4 : y1 + 11).toFixed(1) });
      val.textContent = fmt(b.shown ?? b.delta);
      const lab = narrow
        ? svgEl("text", { class: "wf-lab", x: 0, y: 0, style: "text-anchor: end", transform: `translate(${(x + bw / 2).toFixed(1)},${height - pad.b + 10}) rotate(-45)` })
        : svgEl("text", { class: "wf-lab", x: (x + bw / 2).toFixed(1), y: height - pad.b + 14 });
      lab.textContent = b.label;
      svg.append(r, val, lab);
      if (b.note && !narrow) {
        const nt = svgEl("text", { class: "wf-note", x: (x + bw / 2).toFixed(1), y: height - pad.b + 26 });
        nt.textContent = b.note;
        svg.append(nt);
      }
      svg.append(hit);
    });
    svg.addEventListener("pointerleave", () => show(null));
    show(null);
    return svg;
  });
}
