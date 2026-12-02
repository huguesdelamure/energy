// Graphiques SVG maison : séries temporelles avec lecture au survol, matrice de disponibilité.
// Le SVG est retracé à la largeur réelle du conteneur (texte net), et à chaque redimensionnement.
import * as f from "./fmt.js";
import { h, infoButton, query, setQuery } from "./ui.js";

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
  const run = (force = false) => {
    const nw = Math.round(container.clientWidth);
    if (!nw || (nw === w && !force)) return;
    w = nw;
    container.replaceChildren(...[draw(w)].flat());
  };
  const ro = new ResizeObserver(() => run());
  ro.observe(container);
  run();
  const stop = () => ro.disconnect();
  stop.redraw = () => run(true);
  return stop;
}

// Couleur d'une année, fixe d'un graphique à l'autre (--year-1 = 2015) ; l'année en cours est à l'encre.
export const yearColor = (year, current) => (+year === +current ? "var(--color-ink)" : `var(--year-${((((+year - 2015) % 12) + 12) % 12) + 1})`);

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

// Légende active : clic = masquer ou afficher, double-clic = isoler (ou tout remettre), survol ou focus = mettre en avant.
function seriesLegend(panel, series, st, { extra = "", changed, hover }) {
  panel.el.querySelector(".legend")?.remove();
  const el = h(`<div class="legend active"><div class="lks" role="group" aria-label="Courbes affichées">${series
    .map((s, i) => `<button type="button" class="lk" data-i="${i}" title="Clic : masquer ou afficher. Double-clic : isoler.">${s.swatch ?? `<i class="sw ln" style="--c: ${s.color}"></i>`}${f.esc(s.label)}</button>`)
    .join("")}</div><span class="lkt"><button type="button" class="lka" data-all="1">tout afficher</button><button type="button" class="lka" data-all="0">tout masquer</button></span>${extra}<span class="hint">${infoButton("Glisser sur le graphique pour zoomer, cliquer une courbe pour la garder en avant.")}</span></div>`);
  const buttons = [...el.querySelectorAll(".lk")];
  const sync = () => {
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", !st.hidden.has(series[i].label)));
    el.querySelector('[data-all="1"]').disabled = series.every((s) => !st.hidden.has(s.label));
    el.querySelector('[data-all="0"]').disabled = series.every((s) => st.hidden.has(s.label));
  };
  const apply = () => { sync(); changed(); };
  el.addEventListener("click", (e) => {
    const all = e.target.closest("[data-all]");
    const b = e.target.closest(".lk");
    if (all) for (const s of series) st.hidden[all.dataset.all === "1" ? "delete" : "add"](s.label);
    else if (b) {
      const l = series[b.dataset.i].label;
      st.hidden.has(l) ? st.hidden.delete(l) : st.hidden.add(l);
    } else return;
    apply();
  });
  el.addEventListener("dblclick", (e) => {
    const b = e.target.closest(".lk");
    if (!b) return;
    const l = series[b.dataset.i].label;
    const alone = series.every((s) => s.label === l || st.hidden.has(s.label));
    for (const s of series) alone || s.label === l ? st.hidden.delete(s.label) : st.hidden.add(s.label);
    apply();
  });
  for (const [on, off] of [["pointerover", "pointerout"], ["focusin", "focusout"]]) {
    el.addEventListener(on, (e) => { const b = e.target.closest(".lk"); if (b) hover(series[b.dataset.i].label); });
    el.addEventListener(off, (e) => { if (e.target.closest(".lk")) hover(null); });
  }
  sync();
  panel.el.append(el);
}

/**
 * Série(s) temporelle(s) : lecture au survol, zoom en glissant (double-clic ou bouton pour revenir), et dès deux courbes,
 * mise en avant de la plus proche du pointeur avec la liste des valeurs.
 * opts: { x0, x1, yMin=0, yMax, height=180, yFmt, series: [{ points: [[t, v], ...], cls: "s1"|"s2"|"s3"|"area"|"step",
 *         step: bool, label, fmt, color: "var(--cat-1)" (trait, optionnel), dash: bool, tail: bool, swatch: HTML de légende,
 *         fill: couleur de remplissage (cls "layer", empilement), own: valeurs lues au survol à la place des points }],
 *         band: { points: [[t, lo, hi]] }, refs: [{ v, label }], now, readout, ariaLabel, plain: sans zoom ni mise en avant (graphiques jumelés),
 *         panel: panneau qui reçoit la légende active ; hide: libellés masqués au départ ; param: réglage d'URL qui les
 *         garde ; legendExtra: HTML ajouté à la légende ; delta: série de référence des écarts affichés ;
 *         note: (t) => HTML ajouté sous les valeurs au survol (ex. cause d’un arrêt) }
 */
export function timeChart(container, opts) {
  const { height = 180, yFmt = (v) => f.int(v / 1000), band, refs = [], now, readout, ariaLabel = "" } = opts;
  const lines = !opts.plain && opts.series.length > 1 && !opts.series.some((s) => s.cls === "layer");
  const pad = { l: 34, r: 8, t: 6, b: 18 };
  // L'état des courbes masquées suit le panneau : il survit à un changement de réglage.
  const st = { hidden: new Set(), hot: null, pin: null, zoom: null };
  if (opts.panel) {
    const saved = opts.param ? query()[opts.param] : null;
    const wanted = saved ? saved.split(",") : opts.hide ?? [];
    st.hidden = opts.panel.el.hiddenSeries ??= new Set(saved === "-" ? [] : wanted);
    const save = () => {
      if (!opts.param) return;
      const list = opts.series.map((s) => s.label).filter((l) => st.hidden.has(l));
      const initial = opts.hide ?? [];
      const same = list.length === initial.length && list.every((l) => initial.includes(l));
      setQuery({ [opts.param]: same ? null : list.join(",") || "-" });
    };
    seriesLegend(opts.panel, opts.series, st, {
      extra: opts.legendExtra,
      changed: () => { save(); if (st.hidden.has(st.pin)) st.pin = null; chart.redraw(); },
      hover: (l) => { st.hot = l; paint?.(); },
    });
  }
  let paint = null; // met en avant sans retracer

  const chart = responsive(container, (w) => {
    container.classList.add("tchart");
    const series = opts.series.filter((s) => !st.hidden.has(s.label));
    const [x0, x1] = st.zoom ?? [opts.x0, opts.x1];
    let yMin = opts.yMin ?? 0, yMax = opts.yMax;
    if (st.zoom || yMax == null || (st.hidden.size && opts.panel)) {
      const inside = (p) => p[0] >= x0 && p[0] <= x1;
      const from = series.length ? series : opts.series;
      const vals = from.flatMap((s) => (st.zoom ? s.points.filter(inside) : s.points).map((p) => p[1])).filter((v) => v != null);
      // Pas de Math.max(...) : Safari plafonne vers 65 536 arguments (30 séries de 92 jours le dépassent).
      if (st.zoom && lines && vals.length) {
        const [lo, hi] = f.extent(vals);
        const m = (hi - lo || Math.abs(hi) || 1) * 0.06;
        [yMin, yMax] = [lo - m, hi + m];
        if (lo >= 0 && yMin < 0) yMin = 0;
      } else if (opts.yMax == null) {
        const more = refs.map((x) => x.v).concat(band && !st.zoom ? band.points.map((p) => p[2]) : []);
        yMax = Math.max(1, f.extent(vals.concat(more), 1, 1)[1]) * 1.05;
      }
    }
    const sx = lin(x0, x1, pad.l, w - pad.r);
    const sy = lin(yMin, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": ariaLabel });
    const clip = `clip-${Math.random().toString(36).slice(2, 8)}`;
    const cp = svgEl("clipPath", { id: clip });
    cp.append(svgEl("rect", { x: pad.l, y: 0, width: Math.max(0, w - pad.l - pad.r), height: height - pad.b + 1 }));
    svg.append(cp);
    const ticks = yTicks(yMin, yMax);
    // Zoom serré : des graduations qui se liraient pareil gardent une décimale.
    const names = ticks.map(yFmt);
    const tick = new Set(names).size < names.length && names.every((x) => /^[\d\s−-]+$/.test(x)) ? (v) => yFmt(v * 10).replace(/\s/g, "").replace(/(\d)$/, ",$1") : yFmt;
    for (const v of ticks) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = tick(v);
      svg.append(tx);
    }
    for (const [t, label] of timeTicks(x0, x1, w - pad.l)) {
      if (sx(t) > w - 36) continue; // libellé qui serait coupé au bord droit
      const tx = svgEl("text", { x: sx(t) + 3, y: height - 4 });
      tx.textContent = label;
      svg.append(svgEl("line", { class: "grid-l", x1: sx(t), x2: sx(t), y1: height - pad.b, y2: height - pad.b + 4 }), tx);
    }
    const plot = svgEl("g", { "clip-path": `url(#${clip})` });
    svg.append(plot);
    if (band?.points.length) {
      const top = band.points.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[2]).toFixed(1)}`);
      const bot = band.points.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).reverse();
      plot.append(svgEl("path", { class: "band", d: `M${top.join("L")}L${bot.join("L")}Z` }));
    }
    const paths = new Map();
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
        if (s.step && s.tail !== false && i === s.points.length - 1) d += `H${sx(opts.x1).toFixed(1)}`;
      });
      if (!d) continue;
      if (s.cls === "area" || s.cls === "parea") {
        const first = s.points.find((p) => p[1] != null);
        d += `V${sy(yMin)}H${sx(first[0]).toFixed(1)}Z`;
      }
      if (s.cls === "layer") d += `V${sy(yMin)}H${sx(s.points[0][0]).toFixed(1)}Z`; // couche empilée : refermée sur l'axe
      const css = [s.color ? `stroke: ${s.color}` : "", s.fill ? `fill: ${s.fill}` : "", s.dash ? "stroke-dasharray: 5 3" : ""].filter(Boolean).join("; ");
      const path = svgEl("path", { class: s.cls || "s1", d, style: css || null });
      paths.set(s.label, path);
      plot.append(path);
    }
    for (const r of refs) {
      plot.append(svgEl("line", { class: "capl", x1: pad.l, x2: w - pad.r, y1: sy(r.v), y2: sy(r.v) }));
    }
    if (now && now > x0 && now < x1) {
      svg.append(svgEl("line", { class: "nowl", x1: sx(now), x2: sx(now), y1: pad.t, y2: height - pad.b }));
    }
    paint = () => {
      const hot = [st.hot, st.pin].find((l) => l && paths.has(l)) ?? null;
      svg.classList.toggle("focus", lines && hot != null);
      for (const [l, path] of paths) path.classList.toggle("hot", l === hot || l === st.pin);
      if (hot && lines) plot.append(paths.get(hot)); // au-dessus des autres
    };
    paint();
    if (!readout) return svg;

    const tip = h('<div class="tip" hidden></div>');
    const cursor = svgEl("line", { class: "cursor", y1: pad.t, y2: height - pad.b, visibility: "hidden" });
    const dot = svgEl("circle", { class: "dot", r: 3.5, visibility: "hidden" });
    const sel = svgEl("rect", { class: "zsel", y: pad.t, height: height - pad.b - pad.t, visibility: "hidden" });
    const hit = svgEl("rect", { class: "hit", x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
    svg.append(cursor, dot, sel, hit);
    const at = (e) => {
      const r = svg.getBoundingClientRect(), k = w / r.width;
      return { px: (e.clientX - r.left) * k, py: (e.clientY - r.top) * k, k, r };
    };
    const time = (px) => x0 + (Math.min(w - pad.r, Math.max(pad.l, px)) - pad.l) / (w - pad.l - pad.r) * (x1 - x0);
    // Valeur d'une série à t ; rien au-delà de son dernier point (année en cours…).
    const value = (s, t) => {
      if (s.step) return [s, stepValue(s.points, t), t];
      const i = bisect(s.points, t);
      if (i < 0) return [s, null, null];
      const j = i > 0 && Math.abs(s.points[i - 1][0] - t) < Math.abs(s.points[i][0] - t) ? i - 1 : i;
      const n = s.points.length;
      const gap = n > 1 ? Math.max(s.points[n - 1][0] - s.points[n - 2][0], s.points[1][0] - s.points[0][0]) : Infinity;
      if (Math.abs(s.points[j][0] - t) > gap * 1.5) return [s, null, null];
      return [s, s.own ? s.own[j] : s.points[j][1], s.points[j][0]];
    };
    let drag = null;
    const move = (e) => {
      const { px, py, k, r } = at(e);
      const t = time(px);
      if (drag && Math.abs(px - drag.px) > 6) {
        drag.on = true;
        const a = Math.min(sx(drag.t), sx(t)), b = Math.max(sx(drag.t), sx(t));
        sel.setAttribute("x", a);
        sel.setAttribute("width", b - a);
        sel.setAttribute("visibility", "visible");
      }
      const parts = series.map((s) => value(s, t));
      const tt = parts.find(([s, , x]) => !s.step && x != null)?.[2] ?? t;
      cursor.setAttribute("x1", sx(tt));
      cursor.setAttribute("x2", sx(tt));
      cursor.setAttribute("visibility", "visible");
      const date = opts.tFmt ? opts.tFmt(tt) : f.dateTime(tt);
      const show = ([s, v]) => (v == null ? "–" : (s.fmt || f.int)(v));
      const note = opts.note?.(tt) ?? "";
      if (!lines) {
        readout.innerHTML = `<b>${date}</b> ${parts.map((x) => `${f.esc(x[0].label)} <b>${show(x)}</b>`).join(" ")}${note ? ` ${note}` : ""}`;
        return;
      }
      const known = parts.filter(([, v]) => v != null).sort((a, b) => b[1] - a[1]);
      const near = known.reduce((m, x) => (!m || Math.abs(sy(x[1]) - py) < Math.abs(sy(m[1]) - py) ? x : m), null);
      st.hot = near && Math.abs(sy(near[1]) - py) < 40 ? near[0].label : null;
      paint();
      const hotLabel = st.hot ?? st.pin;
      const hot = known.find(([s]) => s.label === hotLabel);
      dot.setAttribute("visibility", hot ? "visible" : "hidden");
      if (hot) { dot.setAttribute("cx", sx(hot[2])); dot.setAttribute("cy", sy(hot[1])); }
      // Écarts : à la courbe épinglée, sinon à la référence du graphique.
      const ref = opts.delta ? known.find(([s]) => s.label === st.pin) ?? known.find(([s]) => s.label === opts.delta) : null;
      const diff = ([s, v]) => {
        if (!ref) return "";
        if (s === ref[0]) return '<td class="num">réf.</td>';
        const d = v - ref[1];
        return `<td class="num">${d < 0 ? "−" : "+"}${(s.fmt || f.int)(Math.abs(d))}</td>`;
      };
      const MAX = 14;
      const rank = hot ? known.indexOf(hot) : 0;
      const first = Math.max(0, Math.min(rank - (MAX >> 1), known.length - MAX));
      const rows = known.slice(first, first + MAX);
      readout.innerHTML = `<b>${date}</b> ${(hot ? [hot] : known).map((x) => `${f.esc(x[0].label)} <b>${show(x)}</b>`).join(" ")}${note ? ` ${note}` : ""}`;
      tip.innerHTML = `<b>${date}</b><table>${rows
        .map((x) => `<tr${x === hot ? ' class="hot"' : ""}><td>${x[0].swatch ?? (x[0].color ? `<i class="sw ln" style="--c: ${x[0].color}"></i>` : "")}</td><td>${f.esc(x[0].label)}</td><td class="num">${show(x)}</td>${diff(x)}</tr>`)
        .join("")}</table>${known.length > rows.length ? `<span>${known.length - rows.length} autres courbes</span>` : ""}${note ? `<div class="tn">${note}</div>` : ""}`;
      tip.hidden = !known.length;
      const c = container.getBoundingClientRect();
      const x = r.left - c.left + sx(tt) / k;
      const right = x + 16 + tip.offsetWidth < c.width;
      tip.style.left = `${right ? x + 14 : Math.max(0, x - 14 - tip.offsetWidth)}px`;
      tip.style.top = `${r.top - c.top + 4}px`;
    };
    const leave = () => {
      for (const el of [cursor, dot]) el.setAttribute("visibility", "hidden");
      tip.hidden = true;
      st.hot = null;
      paint();
      readout.innerHTML = opts.idle || "&nbsp;";
    };
    hit.addEventListener("pointermove", move);
    hit.addEventListener("pointerleave", () => { if (!drag) leave(); });
    hit.addEventListener("pointerdown", (e) => {
      if (e.button) return;
      const { px } = at(e);
      if (e.pointerType === "touch") { move(e); return; }
      if (opts.plain) return;
      drag = { px, t: time(px), on: false };
      hit.setPointerCapture(e.pointerId);
    });
    hit.addEventListener("pointercancel", () => { drag = null; sel.setAttribute("visibility", "hidden"); });
    hit.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const { on, t: t0 } = drag;
      drag = null;
      const t1 = time(at(e).px);
      if (on) {
        sel.setAttribute("visibility", "hidden");
        const a = Math.min(t0, t1), b = Math.max(t0, t1);
        if (b - a < (opts.x1 - opts.x0) / 500) return;
        st.zoom = [a, b];
        leave();
        chart.redraw();
      } else if (!on && lines) {
        st.pin = st.hot === st.pin ? null : st.hot;
        paint();
        move(e);
      }
    });
    const reset = () => { if (!st.zoom) return; st.zoom = null; leave(); chart.redraw(); };
    hit.addEventListener("dblclick", reset);
    readout.innerHTML = opts.idle || "&nbsp;";
    if (!st.zoom) return [svg, tip];
    const back = h('<button type="button" class="btn zreset">Revenir à la vue entière</button>');
    back.addEventListener("click", reset);
    return [svg, tip, back];
  });
  return chart;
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
