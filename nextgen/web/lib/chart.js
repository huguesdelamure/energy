// Graphiques SVG maison : séries temporelles avec lecture au survol, matrice de disponibilité.
// Le SVG est retracé à la largeur réelle du conteneur (texte net), et à chaque redimensionnement.
import * as f from "./fmt.js";

const NS = "http://www.w3.org/2000/svg";
const DAY = 86400000;

export const lin = (d0, d1, r0, r1) => (v) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);

export function niceStep(span, count) {
  const raw = span / Math.max(count, 1);
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? 10 * p;
}

export function yTicks(lo, hi, count = 4) {
  const s = niceStep(hi - lo, count);
  const out = [];
  for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-9; v += s) out.push(+v.toFixed(10));
  return out;
}

// Graduations temporelles : jours, mois ou années selon l'étendue, en heure de Paris.
export function timeTicks(t0, t1, width) {
  const span = t1 - t0;
  const max = Math.max(2, Math.floor(width / 70));
  const parts = (t) => {
    const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t));
    const g = (k) => +p.find((x) => x.type === k).value;
    return [g("year"), g("month"), g("day")];
  };
  // Minuit de Paris (+01:00 l'hiver, +02:00 l'été) : les graduations tombent sur les jours civils des agrégats.
  const at = (y, m, d) => f.parisMidnight(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  const out = [];
  if (span > 3 * 365 * DAY) {
    let [y] = parts(t0);
    const step = Math.ceil(span / (365 * DAY) / max);
    for (y += 1; at(y, 1, 1) < t1; y += step) out.push([at(y, 1, 1), String(y)]);
  } else if (span > 45 * DAY) {
    let [y, m] = parts(t0);
    const step = Math.max(1, Math.ceil(span / (30.4 * DAY) / max));
    for (m += 1; ; m += step) {
      while (m > 12) { m -= 12; y += 1; }
      const t = at(y, m, 1);
      if (t >= t1) break;
      out.push([t, m === 1 ? String(y) : f.month(t)]);
    }
  } else if (span <= 3 * DAY + 3600000) { // 72 h au pas de 15 min portent 72 h 15
    // Trois jours au plus : heures rondes de Paris (pas de 1 à 12 h), le jour à minuit.
    const HOUR = 3600000;
    const step = [1, 2, 3, 6, 12].find((s) => span / (s * HOUR) <= max) ?? 24;
    let prev = null; // heure locale du pas précédent
    for (let t = Math.ceil(t0 / HOUR) * HOUR; t < t1; t += HOUR) {
      const hh = +f.hm(t).slice(0, 2);
      // Passage à l'heure d'hiver : 2 h revient une seconde fois ; seul ce doublon d'heure locale est sauté (le jour de
      // 23 h du passage à l'heure d'été garde tous ses repères).
      if (hh % step === 0 && hh !== prev) out.push([t, hh === 0 ? f.day(t) : `${hh} h`]);
      prev = hh;
    }
  } else {
    // Minuits de Paris jour après jour (pas des sauts de 24 h, faux les jours de 23 et 25 h).
    const step = Math.max(1, Math.ceil(span / DAY / max));
    const [y, m, d] = parts(t0);
    const dayAt = (k) => f.parisMidnight(new Date(Date.UTC(y, m - 1, d + k)).toISOString().slice(0, 10));
    for (let k = 1, t = dayAt(1); t < t1; k += step, t = dayAt(k)) out.push([t, f.day(t)]);
  }
  return out;
}

export function svgEl(tag, attrs = {}) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  return e;
}

// Rend à la largeur du conteneur et retrace au redimensionnement ; renvoie une fonction d'arrêt.
export function responsive(container, draw) {
  let w = 0;
  const run = () => {
    const nw = Math.round(container.clientWidth);
    if (!nw || nw === w) return;
    w = nw;
    container.replaceChildren(draw(w));
  };
  const ro = new ResizeObserver(run);
  ro.observe(container);
  run();
  return () => ro.disconnect();
}

function bisect(points, t) {
  let lo = 0, hi = points.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// Valeur d'une série en escalier à l'instant t (dernier point <= t).
function stepValue(points, t) {
  let i = bisect(points, t);
  if (i < 0) return null;
  if (points[i][0] > t) i -= 1;
  return i >= 0 ? points[i][1] : null;
}

/**
 * Série(s) temporelle(s).
 * opts: { x0, x1, yMin=0, yMax, height=180, yFmt, series: [{ points: [[t, v], ...], cls: "s1"|"s2"|"s3"|"area"|"step",
 *         step: bool, label, fmt, color: "var(--cat-1)" (trait, optionnel), dash: bool, tail: bool,
 *         fill: couleur de remplissage (cls "layer", empilement), own: valeurs lues au survol à la place des points }], band: { points: [[t, lo, hi]] }, refs: [{ v, label }], now, readout, ariaLabel }
 */
export function timeChart(container, opts) {
  const { x0, x1, height = 180, yMin = 0, yFmt = (v) => f.int(v / 1000), series, band, refs = [], now, readout, ariaLabel = "" } = opts;
  const all = series.flatMap((s) => s.points.map((p) => p[1])).concat(refs.map((r) => r.v), band ? band.points.map((p) => p[2]) : []);
  // Pas de Math.max(...all) : Safari plafonne vers 65 536 arguments (30 séries de 92 jours le dépassent).
  const yMax = opts.yMax ?? Math.max(1, f.extent(all, 1, 1)[1]) * 1.05;
  const pad = { l: 34, r: 8, t: 6, b: 18 };

  return responsive(container, (w) => {
    const sx = lin(x0, x1, pad.l, w - pad.r);
    const sy = lin(yMin, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": ariaLabel });
    for (const v of yTicks(yMin, yMax)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = yFmt(v);
      svg.append(tx);
    }
    for (const [t, label] of timeTicks(x0, x1, w - pad.l)) {
      if (sx(t) > w - 36) continue; // libellé qui serait coupé au bord droit
      const tx = svgEl("text", { x: sx(t) + 3, y: height - 4 });
      tx.textContent = label;
      svg.append(svgEl("line", { class: "grid-l", x1: sx(t), x2: sx(t), y1: height - pad.b, y2: height - pad.b + 4 }), tx);
    }
    if (band?.points.length) {
      const top = band.points.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[2]).toFixed(1)}`);
      const bot = band.points.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).reverse();
      svg.append(svgEl("path", { class: "band", d: `M${top.join("L")}L${bot.join("L")}Z` }));
    }
    for (const s of series) {
      if (!s.points.length) continue;
      let d = "";
      let pen = false;
      s.points.forEach(([t, v], i) => {
        if (v == null) { pen = false; return; }
        const x = sx(t).toFixed(1), y = sy(v).toFixed(1);
        if (s.step && pen) d += `H${x}V${y}`;
        else d += `${pen ? "L" : "M"}${x},${y}`;
        pen = true;
        if (s.step && s.tail !== false && i === s.points.length - 1) d += `H${sx(x1).toFixed(1)}`;
      });
      if (s.cls === "area" || s.cls === "parea") {
        const first = s.points.find((p) => p[1] != null);
        d += `V${sy(yMin)}H${sx(first[0]).toFixed(1)}Z`;
      }
      if (s.cls === "layer") d += `V${sy(yMin)}H${sx(s.points[0][0]).toFixed(1)}Z`; // couche empilée : refermée sur l'axe
      const st = [s.color ? `stroke: ${s.color}` : "", s.fill ? `fill: ${s.fill}` : "", s.dash ? "stroke-dasharray: 5 3" : ""].filter(Boolean).join("; ");
      svg.append(svgEl("path", { class: s.cls || "s1", d, style: st || null }));
    }
    for (const r of refs) {
      svg.append(svgEl("line", { class: "capl", x1: pad.l, x2: w - pad.r, y1: sy(r.v), y2: sy(r.v) }));
    }
    if (now && now > x0 && now < x1) {
      svg.append(svgEl("line", { class: "nowl", x1: sx(now), x2: sx(now), y1: pad.t, y2: height - pad.b }));
    }
    if (readout) {
      const cursor = svgEl("line", { class: "cursor", y1: pad.t, y2: height - pad.b, visibility: "hidden" });
      const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
      svg.append(cursor, hit);
      const move = (e) => {
        const r = svg.getBoundingClientRect();
        const t = x0 + ((e.clientX - r.left) * (w / r.width) - pad.l) / (w - pad.l - pad.r) * (x1 - x0);
        if (t < x0 || t > x1) return;
        const parts = series.map((s) => {
          if (s.step) return [s, stepValue(s.points, t), t];
          const i = bisect(s.points, t);
          const j = i > 0 && Math.abs(s.points[i - 1][0] - t) < Math.abs(s.points[i][0] - t) ? i - 1 : i;
          return [s, s.own ? s.own[j] : s.points[j]?.[1], s.points[j]?.[0]];
        });
        const tt = parts.find(([s]) => !s.step)?.[2] ?? t;
        cursor.setAttribute("x1", sx(tt));
        cursor.setAttribute("x2", sx(tt));
        cursor.setAttribute("visibility", "visible");
        readout.innerHTML = `<b>${opts.tFmt ? opts.tFmt(tt) : f.dateTime(tt)}</b> ${parts
          .map(([s, v]) => `${f.esc(s.label)} <b>${v == null ? "–" : (s.fmt || f.int)(v)}</b>`)
          .join(" ")}`;
      };
      hit.addEventListener("pointermove", move);
      hit.addEventListener("pointerleave", () => {
        cursor.setAttribute("visibility", "hidden");
        readout.innerHTML = opts.idle || "&nbsp;";
      });
      readout.innerHTML = opts.idle || "&nbsp;";
    }
    return svg;
  });
}

/**
 * Matrice de disponibilité : une ligne par tranche, groupées par site.
 * rows: [{ code, site, href, hot, cap, steps: [[t0, t1, mw, forced]], title }], x0, x1, now, readout
 */
export function matrix(container, { rows, x0, x1, now, readout }) {
  const ROW = 12, GAP = 5, LABEL = 44;
  let y = 14;
  const placed = rows.map((r, i) => {
    if (i && r.site !== rows[i - 1].site) y += GAP;
    const p = { ...r, y };
    y += ROW;
    return p;
  });
  const height = y + 4;

  return responsive(container, (w) => {
    const sx = lin(x0, x1, LABEL, w);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": "Disponibilité de chaque tranche" });
    const defs = svgEl("defs");
    defs.innerHTML = '<pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" class="on"/><rect width="2" height="4" class="off"/></pattern>';
    svg.append(defs);
    const hover = svgEl("rect", { class: "hover-row", x: 0, width: w, height: ROW, visibility: "hidden" });
    for (const r of placed) {
      const g = svgEl("a", { href: r.href });
      g.append(svgEl("rect", { class: "on", x: LABEL, y: r.y, width: w - LABEL, height: ROW - 2 }));
      for (const [a, b, v, forced] of r.steps) {
        const cls = v > 0 ? "reduced" : forced ? "forced" : "off";
        g.append(svgEl("rect", { class: cls, x: sx(Math.max(a, x0)).toFixed(1), y: r.y, width: Math.max(sx(Math.min(b, x1)) - sx(Math.max(a, x0)), 0.8).toFixed(1), height: ROW - 2 }));
      }
      const lab = svgEl("text", { class: `lab${r.hot ? " hot" : ""}`, x: LABEL - 6, y: r.y + ROW - 3.5 });
      lab.textContent = r.code;
      g.append(lab);
      svg.append(g);
    }
    for (const [t, label] of timeTicks(x0, x1, w - LABEL)) {
      if (Math.abs(sx(t) - sx(now)) < 36) continue;
      svg.append(svgEl("line", { class: "mgrid", x1: sx(t), x2: sx(t), y1: 10, y2: height }));
      const tx = svgEl("text", { x: sx(t) + 3, y: 9 });
      tx.textContent = label;
      svg.append(tx);
    }
    svg.append(svgEl("line", { class: "nowl", x1: sx(now), x2: sx(now), y1: 0, y2: height }));
    const tn = svgEl("text", { class: "tick now", x: sx(now) + 3, y: 9 });
    tn.textContent = f.day(now);
    svg.append(tn, hover);

    if (readout) {
      const idle = readout.innerHTML;
      svg.addEventListener("pointermove", (e) => {
        const b = svg.getBoundingClientRect();
        const px = (e.clientX - b.left) * (w / b.width), py = (e.clientY - b.top) * (height / b.height);
        const r = placed.find((p) => py >= p.y && py < p.y + ROW);
        if (!r) return;
        hover.setAttribute("y", r.y);
        hover.setAttribute("visibility", "visible");
        const t = x0 + ((px - LABEL) / (w - LABEL)) * (x1 - x0);
        if (px < LABEL) {
          readout.innerHTML = `<b>${f.esc(r.code)}</b> ${f.esc(r.title)}`;
          return;
        }
        const st = r.steps.find(([a, b2]) => a <= t && t < b2);
        const v = st ? st[2] : r.cap;
        readout.innerHTML = `<b>${f.esc(r.code)}</b> ${f.date(t)} <b>${f.int(v)}</b> / ${f.int(r.cap)} MW${st ? (st[3] ? " fortuit" : " programmé") : ""}${t > now ? ", annoncé" : ""}`;
      });
      svg.addEventListener("pointerleave", () => {
        hover.setAttribute("visibility", "hidden");
        readout.innerHTML = idle;
      });
    }
    return svg;
  });
}
