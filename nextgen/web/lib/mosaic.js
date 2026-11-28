// Mosaïque production x intensité : une barre par pays, largeur = production (TWh), hauteur = intensité
// (gCO2e/kWh) ; l'aire de chaque barre est proportionnelle aux émissions. Lecture au survol.
import { lin, responsive, svgEl, yTicks } from "./chart.js";
import * as f from "./fmt.js";

/**
 * items : [{ name, group, production, intensity, cls }] dans l'ordre d'affichage (cls = classe de remplissage).
 * opts : { height = 360, yMax, readout, idle, ariaLabel }
 */
export function mosaic(container, items, opts = {}) {
  const { height = 360, readout } = opts;
  const total = items.reduce((s, it) => s + it.production, 0);
  const yMax = opts.yMax ?? Math.max(100, ...items.map((it) => it.intensity)) * 1.05;
  const pad = { l: 46, r: 10, t: 10, b: 32 };
  let acc = 0;
  const bars = items.map((it) => {
    const b = { ...it, x0: acc, x1: acc + it.production };
    acc += it.production;
    return b;
  });

  const show = (b) => {
    if (!readout) return;
    readout.innerHTML = b
      ? `<b>${f.esc(b.name)}</b>${b.group && b.group !== b.name ? ` ${f.esc(b.group)}` : ""} production <b>${f.dec1(b.production)} TWh</b> intensité <b>${f.int(b.intensity)} gCO2e/kWh</b> émissions <b>${f.dec1((b.production * b.intensity) / 1000)} Mt</b>`
      : opts.idle || "&nbsp;";
  };

  return responsive(container, (w) => {
    const sx = lin(0, total || 1, pad.l, w - pad.r);
    const sy = lin(0, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": opts.ariaLabel || "" });
    for (const v of yTicks(0, yMax, 5)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = f.int(v);
      svg.append(tx);
    }
    for (const v of yTicks(0, total || 1, Math.max(2, Math.floor((w - pad.l) / 90)))) {
      svg.append(svgEl("line", { class: "grid-l", x1: sx(v), x2: sx(v), y1: height - pad.b, y2: height - pad.b + 4 }));
      const tx = svgEl("text", { class: "xtick", x: sx(v), y: height - pad.b + 14 });
      tx.textContent = f.int(v);
      svg.append(tx);
    }
    const xt = svgEl("text", { class: "axt", x: w - pad.r, y: height - 3, style: "text-anchor: end" });
    xt.textContent = "production cumulée, TWh";
    const yt = svgEl("text", { class: "axt", x: 2, y: pad.t + 2, style: "text-anchor: start" });
    yt.textContent = "gCO2e/kWh";
    svg.append(xt, yt);

    // Motif hachuré (catégorie neutre hachurée) : défini dans chaque SVG, couleurs portées par les classes CSS.
    const defs = svgEl("defs");
    const pat = svgEl("pattern", { id: "mos-hatch", width: 5, height: 5, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    pat.append(svgEl("rect", { class: "mos-hatch-bg", width: 5, height: 5 }), svgEl("line", { class: "mos-hatch-ln", x1: 0, y1: 0, x2: 0, y2: 5 }));
    defs.append(pat);
    svg.append(defs);
    const g = svgEl("g");
    const cur = svgEl("rect", { class: "mos-cur", visibility: "hidden" });
    for (const b of bars) {
      const x = sx(b.x0), bw = Math.max(0.5, sx(b.x1) - x), y = sy(b.intensity);
      const r = svgEl("rect", { class: `mos ${b.cls || ""}`, x: x.toFixed(2), y: y.toFixed(2), width: bw.toFixed(2), height: (sy(0) - y).toFixed(2) });
      r.addEventListener("pointerenter", () => {
        cur.setAttribute("x", x); cur.setAttribute("y", y); cur.setAttribute("width", bw); cur.setAttribute("height", sy(0) - y);
        cur.setAttribute("visibility", "visible");
        show(b);
      });
      g.append(r);
      // Nom en clair si la barre est assez large.
      if (bw >= 34 && sy(0) - y >= 16) {
        const tx = svgEl("text", { class: "mos-lab", x: (x + bw / 2).toFixed(1), y: (y + 12).toFixed(1) });
        tx.textContent = b.name.length * 6 > bw ? b.name.slice(0, Math.max(2, Math.floor(bw / 6.2) - 1)) + "." : b.name;
        g.append(tx);
      }
    }
    g.addEventListener("pointerleave", () => { cur.setAttribute("visibility", "hidden"); show(null); });
    svg.append(g, cur);
    show(null);
    return svg;
  });
}
