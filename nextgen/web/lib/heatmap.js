// Carte de chaleur colonnes x lignes (jour x heure, mois x heure…), rampe séquentielle à une teinte.
import { responsive, svgEl } from "./chart.js";
import * as f from "./fmt.js";

/**
 * opts : { cols: [{ t, label }] (axe X, ex. jours), rows: [labels] (axe Y, ex. 0..23 h),
 *          values: number[][] (values[col][row], null = absent), min, max, diverging (bool : centre en 0),
 *          height = 240, fmt, colFmt, rowFmt (axe), rowName (lecture, défaut rowFmt), padLeft = 34,
 *          colorFn (v -> couleur CSS, remplace la rampe), readout, ariaLabel }
 * Couleurs : --heat-lo -> --heat-hi (séquentiel) ; en divergent, --heat-neg pour les valeurs < 0.
 */
export function heatmap(container, opts) {
  const { cols, rows, values, height = 240, fmt = f.int, colFmt = (c) => c.label, rowFmt = String, readout, diverging = false } = opts;
  const rowName = opts.rowName ?? rowFmt;
  const all = values.flat().filter((v) => v != null);
  const [lo, hi] = f.extent(all);
  const min = opts.min ?? lo, max = opts.max ?? hi;
  const pad = { l: opts.padLeft ?? 34, r: 8, t: 6, b: 18 };

  const color = opts.colorFn ? (v) => (v == null ? "var(--color-paper)" : opts.colorFn(v)) : (v) => {
    if (v == null) return "var(--color-paper)";
    if (diverging && v < 0) {
      const k = Math.round(Math.min(1, v / (min || -1)) * 100);
      return `color-mix(in oklch, var(--heat-neg) ${k}%, var(--heat-mid))`;
    }
    const lo = diverging ? 0 : min;
    const k = Math.round(Math.max(0, Math.min(1, (v - lo) / (max - lo || 1))) * 100);
    return `color-mix(in oklch, var(--heat-hi) ${k}%, ${diverging ? "var(--heat-mid)" : "var(--heat-lo)"})`;
  };

  return responsive(container, (w) => {
    const cw = (w - pad.l - pad.r) / cols.length;
    const rh = (height - pad.t - pad.b) / rows.length;
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": opts.ariaLabel || "" });
    const g = svgEl("g", { "shape-rendering": "crispEdges" });
    cols.forEach((c, i) => {
      rows.forEach((_, j) => {
        g.append(svgEl("rect", { x: (pad.l + i * cw).toFixed(2), y: (pad.t + j * rh).toFixed(2), width: (cw + 0.6).toFixed(2), height: (rh + 0.6).toFixed(2), style: `fill: ${color(values[i][j])}` }));
      });
    });
    svg.append(g);
    const rstep = Math.ceil(rows.length / Math.max(1, Math.floor((height - pad.t - pad.b) / 14)));
    rows.forEach((r, j) => {
      if (j % rstep) return;
      const tx = svgEl("text", { class: "ytick", x: pad.l - 5, y: pad.t + (j + 0.5) * rh + 3.5 });
      tx.textContent = rowFmt(r);
      svg.append(tx);
    });
    const cstep = Math.ceil(cols.length / Math.max(1, Math.floor((w - pad.l) / 70)));
    cols.forEach((c, i) => {
      if (i % cstep) return;
      const tx = svgEl("text", { x: pad.l + i * cw + 2, y: height - 4 });
      tx.textContent = colFmt(c);
      svg.append(tx);
    });
    if (readout) {
      const box = svgEl("rect", { class: "hcur", width: cw, height: rh, visibility: "hidden" });
      const hit = svgEl("rect", { x: pad.l, y: pad.t, width: w - pad.l - pad.r, height: height - pad.t - pad.b, fill: "transparent" });
      svg.append(box, hit);
      hit.addEventListener("pointermove", (e) => {
        const r = svg.getBoundingClientRect();
        const x = (e.clientX - r.left) * (w / r.width), y = (e.clientY - r.top) * (height / r.height);
        const i = Math.min(cols.length - 1, Math.max(0, Math.floor((x - pad.l) / cw)));
        const j = Math.min(rows.length - 1, Math.max(0, Math.floor((y - pad.t) / rh)));
        box.setAttribute("x", pad.l + i * cw);
        box.setAttribute("y", pad.t + j * rh);
        box.setAttribute("visibility", "visible");
        readout.innerHTML = `<b>${colFmt(cols[i])}</b> ${f.esc(rowName(rows[j]))} <b>${values[i][j] == null ? "–" : fmt(values[i][j])}</b>`;
      });
      hit.addEventListener("pointerleave", () => { box.setAttribute("visibility", "hidden"); readout.innerHTML = opts.idle || "&nbsp;"; });
      readout.innerHTML = opts.idle || "&nbsp;";
    }
    return svg;
  });
}

// Légende de la rampe : bande dégradée, bornes.
export function heatLegend(min, max, fmt = f.int, diverging = false) {
  const grad = diverging
    ? "linear-gradient(90deg, var(--heat-neg), var(--heat-mid), var(--heat-hi))"
    : "linear-gradient(90deg, var(--heat-lo), var(--heat-hi))";
  return `<span class="heatleg"><span>${fmt(min)}</span><i style="background: ${grad}"></i><span>${fmt(max)}</span></span>`;
}
