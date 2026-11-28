// Courbes sur axe X numérique (monotones, histogrammes, corrélations…), avec lecture au survol.
import { lin, responsive, svgEl, yTicks } from "./chart.js";
import * as f from "./fmt.js";

function nearest(points, x) {
  let lo = 0, hi = points.length - 1;
  if (hi < 0) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < x) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo - 1][0] - x) < Math.abs(points[lo][0] - x)) lo -= 1;
  return points[lo];
}

/**
 * opts : { series: [{ label, color, points: [[x, y], ...], dash, width, area }], xMin, xMax, yMin, yMax, height = 220,
 *          xFmt, yFmt, xInt (graduations X entières), xTitle, yTitle, readout, idle, ariaLabel, refs: [{ x } | { y }] }
 * Les points de chaque série sont triés par x croissant.
 */
export function xyChart(container, opts) {
  const { series, height = 220, xFmt = f.int, yFmt = f.int, readout, refs = [], ariaLabel = "" } = opts;
  const xs = series.flatMap((s) => s.points.map((p) => p[0]));
  const ys = series.flatMap((s) => s.points.map((p) => p[1])).filter((v) => v != null);
  const [xLo, xHi] = f.extent(xs), [yLo, yHi] = f.extent(ys, 0, 0);
  const xMin = opts.xMin ?? xLo, xMax = opts.xMax ?? (xHi > xLo ? xHi : xLo + 1);
  const yMin = opts.yMin ?? yLo, yMax = opts.yMax ?? (yHi * 1.05 || 1);
  const pad = { l: 44, r: 14, t: opts.yTitle ? 20 : 10, b: opts.xTitle ? 32 : 20 };

  return responsive(container, (w) => {
    const sx = lin(xMin, xMax, pad.l, w - pad.r);
    const sy = lin(yMin, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": ariaLabel });
    for (const v of yTicks(yMin, yMax, 4)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = yFmt(v);
      svg.append(tx);
    }
    // Graduations X : entières si xInt (années…) ; la dernière est calée à droite pour ne pas déborder.
    const xt = yTicks(xMin, xMax, Math.max(2, Math.floor((w - pad.l) / 80))).filter((v) => !opts.xInt || Number.isInteger(v));
    for (const v of xt) {
      svg.append(svgEl("line", { class: "grid-l", x1: sx(v), x2: sx(v), y1: height - pad.b, y2: height - pad.b + 4 }));
      const edge = sx(v) > w - pad.r - 24;
      const tx = svgEl("text", { class: "xtick", x: edge ? w - 2 : sx(v), y: height - pad.b + 14, style: edge ? "text-anchor: end" : null });
      tx.textContent = xFmt(v);
      svg.append(tx);
    }
    if (opts.xTitle) {
      const tx = svgEl("text", { class: "axt", x: w - pad.r, y: height - 3, style: "text-anchor: end" });
      tx.textContent = opts.xTitle;
      svg.append(tx);
    }
    if (opts.yTitle) {
      const tx = svgEl("text", { class: "axt", x: 2, y: 11, style: "text-anchor: start" });
      tx.textContent = opts.yTitle;
      svg.append(tx);
    }
    for (const r of refs) {
      if (r.y != null) svg.append(svgEl("line", { class: "capl", x1: pad.l, x2: w - pad.r, y1: sy(r.y), y2: sy(r.y) }));
      if (r.x != null) svg.append(svgEl("line", { class: "capl", x1: sx(r.x), x2: sx(r.x), y1: pad.t, y2: height - pad.b }));
    }
    for (const s of series) {
      let d = "", pen = false;
      for (const [x, y] of s.points) {
        if (y == null) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
        pen = true;
      }
      if (!d) continue;
      if (s.area) {
        const first = s.points.find((p) => p[1] != null), last = s.points.findLast((p) => p[1] != null);
        svg.append(svgEl("path", { class: "xyarea", d: `${d}L${sx(last[0]).toFixed(1)},${sy(Math.max(0, yMin))}L${sx(first[0]).toFixed(1)},${sy(Math.max(0, yMin))}Z`, style: `fill: ${s.color}` }));
      }
      svg.append(svgEl("path", {
        class: "xyl", d,
        style: `stroke: ${s.color}; stroke-width: ${s.width ?? 1.75}${s.dash ? "; stroke-dasharray: 5 3" : ""}`,
      }));
    }
    if (readout) {
      const cursor = svgEl("line", { class: "cursor", y1: pad.t, y2: height - pad.b, visibility: "hidden" });
      const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
      svg.append(cursor, hit);
      hit.addEventListener("pointermove", (e) => {
        const r = svg.getBoundingClientRect();
        const x = xMin + (((e.clientX - r.left) * (w / r.width) - pad.l) / (w - pad.l - pad.r)) * (xMax - xMin);
        cursor.setAttribute("x1", sx(x));
        cursor.setAttribute("x2", sx(x));
        cursor.setAttribute("visibility", "visible");
        readout.innerHTML = `<b>${xFmt(x)}</b> ${series
          .map((s) => {
            const p = nearest(s.points, x);
            return `${f.esc(s.label)} <b>${p?.[1] == null ? "–" : (s.fmt || yFmt)(p[1])}</b>`;
          })
          .join(" ")}`;
      });
      hit.addEventListener("pointerleave", () => {
        cursor.setAttribute("visibility", "hidden");
        readout.innerHTML = opts.idle || "&nbsp;";
      });
      readout.innerHTML = opts.idle || "&nbsp;";
    }
    return svg;
  });
}
