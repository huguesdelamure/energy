// Hydraulique : grands aménagements (production horaire par site), carte des installations, STEP et prix,
// hydraulicité (cumul annuel), réservoirs, indisponibilités REMIT.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import { heatmap } from "../lib/heatmap.js";
import { STATIC } from "../lib/map-raster.js";
import { countriesLayer, HitGrid, mapView, prepareCountries, rgba, token } from "../lib/map.js";
import * as f from "../lib/fmt.js";
import { choice, empty, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const HOUR = 3600000;

// Plage libre (?du=&au=) : seul le panneau « STEP et prix » la suit ; le reste décrit l'état actuel.
export const FREE_RANGE = true;

// Type de site (hydro/plants, hydro/outages) : libellé court, token de couleur.
const KINDS = { step: ["STEP", "--hydro-step"], lac: ["lac", "--hydro-lac"], fil: ["fil", "--fuel-hydraulique"] };
const kindTag = (k) => {
  const [l, c] = KINDS[k] ?? [k || "?", "--color-muted"];
  return `<span class="tag ht" style="--pc: var(${c})">${f.esc(l)}</span>`;
};
// Technologies du registre ODRÉ (hydro/installations) : libellé, token ; valeur inconnue en neutre.
const TECH = {
  "Pompage turbinage": ["STEP", "--hydro-step"],
  Lac: ["Lac", "--hydro-lac"],
  "Eclusée": ["Éclusée", "--hydro-eclusee"],
  "Fil de l'eau": ["Fil de l’eau", "--fuel-hydraulique"],
};
const techOf = (x) => TECH[x] ?? [x || "autre", "--color-muted"];

// Noms en capitales (RTE, ODRÉ) en casse de titre : « CHATEAUNEUF-DU-RHONE » -> « Chateauneuf-du-Rhone ».
const SMALL = new Set(["du", "de", "des", "les", "la", "le", "sur", "en", "et"]);
function siteName(s) {
  return String(s ?? "").toLowerCase().replace(/\s+\)/g, ")").replace(/[a-zà-öø-ÿ]+/g, (w, i, all) => {
    if (w === "d" && all[i + 1] === "'") return w;
    if (i > 0 && SMALL.has(w) && all[i - 1] === "-") return w;
    return w[0].toUpperCase() + w.slice(1);
  });
}

// Pays des réservoirs en français.
const regionName = (() => {
  try {
    const dn = new Intl.DisplayNames("fr", { type: "region" });
    return (c) => { try { return dn.of(c) ?? c; } catch { return c; } };
  } catch { return (c) => c; }
})();

// Fonctions d'arrêt d'un panneau (observateurs de taille, carte) : remises à zéro à chaque retracé.
function stopper(all) {
  let fns = [];
  const s = { reset() { fns.forEach((fn) => fn?.()); fns = []; }, add(fn) { fns.push(fn); } };
  all.push(() => s.reset());
  return s;
}

let countriesP = null; // contours Natural Earth, chargés une fois ; carte sans fond plutôt qu'en échec
function countries() {
  countriesP ??= fetch(`${STATIC}ne_50m_admin_0_countries.geojson`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(prepareCountries)
    .catch((e) => { countriesP = null; console.warn("contours de pays indisponibles", e); return []; });
  return countriesP;
}

export async function render(app, { signal }) {
  document.title = "Hydraulique, energy";
  const stops = [];
  const head = h('<div class="title"><h1>Hydraulique</h1><p>Grands aménagements, STEP, hydraulicité, réservoirs et indisponibilités.</p></div>');
  const kpiSlot = h('<div class="kpis" aria-busy="true"><div class="kpi"><small>&nbsp;</small><span class="v skel" style="width:8ch">&nbsp;</span><span class="s">&nbsp;</span></div></div>');

  const wallP = panel({
    title: "Grands aménagements",
    note: "MW, production horaire publiée par RTE, échelle de 0 à la capacité de chaque site",
    legend: '<span><i class="sw line"></i>Production horaire (négatif : pompage)</span><span><i class="sw off"></i>Groupes indisponibles en ce moment (REMIT)</span>',
  });
  const regP = panel({ title: "Hydraulique régionale en direct", note: "" });
  const mapP = panel({ title: "Carte des installations", note: "registre ODRÉ, installations de 50 MW et plus" });
  const instP = panel({ title: "Installations", note: "", readout: false });
  const stepP = panel({ title: "STEP et prix", note: "" });
  const yearP = panel({ title: "Hydraulicité", note: "" });
  const resP = panel({ title: "Réservoirs", note: "" });
  const outP = panel({ title: "Indisponibilités hydrauliques", note: "", readout: false });

  const g1 = h('<div class="grid one"></div>');
  g1.append(wallP.el, regP.el);
  const g2 = h('<div class="grid even"></div>');
  g2.append(mapP.el, instP.el);
  const g3 = h('<div class="grid one"></div>');
  g3.append(stepP.el);
  const g4 = h('<div class="grid even"></div>');
  g4.append(yearP.el, resP.el);
  const g5 = h('<div class="grid one"></div>');
  g5.append(outP.el);
  app.append(head, kpiSlot, g1, g2, g3, g4, g5);

  // Requêtes partagées entre les indicateurs et les panneaux : une seule requête tant qu'elle réussit ; un échec
  // est oublié, pour que « Réessayer » relance vraiment la requête.
  const shared = (endpoint, params) => {
    let p = null;
    return () => (p ??= get(endpoint, params, signal).catch((e) => { p = null; throw e; }));
  };
  const plants24 = shared("hydro/plants", { hours: 24 });
  const outages = shared("hydro/outages", {});
  const yearly = shared("hydro/yearly", {});
  const resFR = shared("hydro/reservoirs", { countries: "FR" });
  const installs = shared("hydro/installations", {});

  renderKpis(kpiSlot, { plants24, outages, yearly, resFR }, signal);
  renderWall(wallP, plants24, signal);
  renderRegional(regP, signal, stopper(stops));
  renderMap(mapP, instP, installs, signal, stopper(stops));
  renderStep(stepP, signal, stopper(stops));
  renderYearly(yearP, yearly, signal, stopper(stops));
  renderReservoirs(resP, resFR, signal, stopper(stops));
  renderOutages(outP, outages, signal);

  return () => stops.forEach((s) => s());
}

// --- Indicateurs ---------------------------------------------------------------------------------------------------

function renderKpis(slot, { plants24, outages, yearly, resFR }, signal) {
  Promise.allSettled([plants24(), outages(), yearly(), resFR()]).then(([p, o, y, r]) => {
    if (signal.aborted) return;
    const items = [];
    if (p.status === "fulfilled") {
      const sites = p.value.data.filter((s) => s.published);
      const last = p.value.meta.last;
      const fresh = document.getElementById("fresh");
      if (last && fresh) fresh.innerHTML = `RTE <b>${f.dateTime(last)}</b>`;
      let gen = 0, stepGen = 0, pump = 0;
      for (const s of sites) {
        const v = s.last ?? 0;
        if (v > 0) gen += v;
        if (s.type === "step") v > 0 ? (stepGen += v) : (pump -= v);
      }
      items.push({ label: `Grands aménagements ${last ? f.hm(last) : ""}`, value: f.int(gen), unit: "MW", sub: `${sites.length} sites publiés par RTE` });
      items.push({ label: `STEP ${last ? f.hm(last) : ""}`, value: f.int(stepGen), unit: "MW", sub: `turbinage ; pompage ${f.int(pump)} MW` });
    } else items.push({ label: "Grands aménagements", value: "–", sub: "données indisponibles" });
    if (o.status === "fulfilled") {
      const on = o.value.data.filter((m) => m.ongoing);
      const eics = new Set(on.map((m) => m.eic || m.unit));
      // Puissance disponible inconnue : message compté, MW non (on ne suppose pas un arrêt complet).
      const mw = on.reduce((s, m) => s + (m.available == null ? 0 : Math.max(0, (m.capacity ?? 0) - m.available)), 0);
      items.push({ label: "Groupes indisponibles", value: f.int(eics.size), unit: "groupes", sub: `${f.int(mw)} MW, messages REMIT en cours`, hot: eics.size > 0 });
    } else items.push({ label: "Groupes indisponibles", value: "–", sub: "données indisponibles" });
    if (y.status === "fulfilled") {
      const years = y.value.data.years ?? {};
      const keys = Object.keys(years).sort();
      const cur = keys.at(-1), prev = years[String(+cur - 1)];
      const last = cur ? years[cur].at(-1) : null;
      if (last) {
        const ref = prev?.find((d) => d[0] === last[0]);
        const tot = last[4], refTot = ref?.[4];
        const d = refTot ? (tot - refTot) / refTot : null;
        items.push({ label: `Production cumulée ${cur}`, value: f.dec1(tot / 1000), unit: "TWh", sub: d == null ? "depuis le 1er janvier" : `${d >= 0 ? "+" : "−"}${f.pct(Math.abs(d))} % par rapport à ${+cur - 1} à date` });
      }
    }
    items.push(reservoirKpi(r.status === "fulfilled" ? r.value : null));
    slot.replaceWith(kpis(items));
  });
}

// Remplissage FR : dernière semaine publiée rapportée à la moyenne des années complètes à la même semaine.
function reservoirKpi(res) {
  const s = res?.data?.series?.FR;
  const years = Object.keys(s?.years ?? {}).sort();
  const pts = years.length ? s.years[years.at(-1)] : [];
  const last = pts.at(-1);
  if (!last) return { label: "Réservoirs FR", value: "–", sub: "collecte en cours" };
  const mean = s.stats?.find((x) => x[0] === last[0])?.[2];
  if (!mean) return { label: "Réservoirs FR", value: f.dec1(last[1] / 1e6), unit: "TWh", sub: `semaine ${last[0]}, moyenne pas encore calculée` };
  const cy = s.complete_years ?? [];
  const span = cy.length > 1 ? `${cy[0]}–${cy.at(-1)}` : String(cy[0] ?? "");
  return { label: "Réservoirs FR", value: f.int((100 * last[1]) / mean), unit: "%", sub: `de la moyenne ${span} à la semaine ${last[0]}` };
}

// --- Mur des grands aménagements ---------------------------------------------------------------------------------

// Graduations en MW : multiples ronds (100 à 500, 4 traits au plus sous la capacité), plus la capacité ; sous zéro,
// mêmes multiples jusqu'au pompage maximal de la fenêtre.
function axis(cap, lo) {
  const step = [100, 200, 300, 400, 500, 1000, 2000].find((s) => cap / s <= 4) ?? 2000;
  const pos = [];
  for (let v = 0; v < cap * 0.88; v += step) pos.push(v);
  const neg = [];
  let bottom = 0;
  if (lo < 0) {
    bottom = -Math.ceil(-lo / step) * step;
    for (let v = -step; v >= bottom; v -= step) neg.unshift(v);
  }
  return { ticks: [...neg, ...pos], bottom };
}

function renderWall(p, plants24, signal) {
  let hours = ["24", "72", "168"].includes(query().mur) ? query().mur : "24";
  const tools = h('<div class="tools"></div>');
  tools.append(choice("Fenêtre", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ mur: v === "24" ? null : v }); draw(); }));
  p.tools.append(tools);
  const draw = () => load(p.body, () => (hours === "24" ? plants24() : get("hydro/plants", { hours }, signal)), (res) => {
    const all = res.data ?? [];
    const sites = all.filter((s) => s.published);
    if (!sites.length || !res.meta.from || !res.meta.last) return empty(p.body, "Aucune production publiée sur la fenêtre.");
    drawWall(p, sites, all.filter((s) => !s.published), res.meta);
  }, { signal, rows: 6 });
  draw();
}

function drawWall(p, sites, hidden, meta) {
  const t0 = t(meta.from), t1 = t(meta.last), now = t(meta.now);
  const n = Math.max(2, Math.round((t1 - t0) / HOUR) + 1);
  const times = Array.from({ length: n }, (_, i) => t0 + i * HOUR);
  const xFmt = t1 - t0 > 30 * HOUR ? f.day : f.hm;
  const xl = [times[0], times[Math.floor((n - 1) / 2)], times[n - 1]].map(xFmt);

  const cells = sites.map((s, k) => {
    const vals = new Array(n).fill(null);
    for (const [a, v] of s.points ?? []) {
      const i = Math.round((t(a) - t0) / HOUR);
      if (i >= 0 && i < n) vals[i] = v;
    }
    const [lo, hi] = f.extent(vals, 0, 0);
    // Capacité absente (SAINT-PIERRE) : échelle sur le maximum de la fenêtre, sans trait ni pourcentage.
    const cap = s.capacity > 0 ? s.capacity : null;
    const scale = Math.max(cap ?? 0, hi, 50);
    const top = scale * 1.08;
    const ax = axis(cap ?? scale, s.type === "step" ? lo : 0);
    const y = (v) => (100 * (top - Math.max(ax.bottom, v)) / (top - ax.bottom)).toFixed(2);
    const on = (s.outages ?? []).filter((o) => t(o.start) <= now && now < t(o.end));
    const groups = new Set(on.map((o) => o.unit));
    const back = on.length ? Math.min(...on.map((o) => t(o.end))) : null;
    // « arrêté » seulement si la puissance disponible est connue et nulle ; inconnue = « indisponible ».
    const stopped = on.every((o) => o.available != null && o.available <= 0);
    const flag = groups.size
      ? `${groups.size} groupe${groups.size > 1 ? "s" : ""} ${stopped ? `arrêté${groups.size > 1 ? "s" : ""}` : "indisponible" + (groups.size > 1 ? "s" : "")}, retour ${f.day(back)}`
      : "";
    return { s, k, vals, cap, y, ax, flag, last: vals.findLast((v) => v != null) ?? null };
  });

  const path = (c) => {
    let d = "", pen = false;
    c.vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${((i / (n - 1)) * 100).toFixed(2)},${c.y(v)}`;
      pen = true;
    });
    return d;
  };

  // Légende par type : nombre de sites, capacité, production à l'heure affichée.
  const types = ["step", "lac", "fil"].filter((k) => cells.some((c) => c.s.type === k));
  const leg = types.map((k) => {
    const m = cells.filter((c) => c.s.type === k);
    const cap = m.reduce((s, c) => s + (c.cap ?? 0), 0);
    return `<div class="lp" data-g="${k}" style="--pc: var(${KINDS[k][1]})"><i aria-hidden="true"></i><b>${KINDS[k][0]}</b><span>${m.length} site${m.length > 1 ? "s" : ""}, ${f.int(cap)} MW</span><span class="gv"></span></div>`;
  }).join("");

  const html = cells.map((c) => {
    const { s, ax, y } = c;
    const ticks = c.cap ? [...ax.ticks, c.cap] : ax.ticks;
    const d = path(c);
    const full = c.vals.every((v) => v != null);
    const kind = KINDS[s.type] ?? [s.type, "--color-muted"];
    return `<div class="cell" data-k="${c.k}" title="${f.esc(siteName(s.site))}, ${f.esc(kind[0])}, ${s.units?.length ?? 0} groupe${(s.units?.length ?? 0) > 1 ? "s" : ""}" style="--pc: var(${kind[1]})">
  <div class="ch"><b>${f.esc(siteName(s.site))}</b><span class="tag">${f.esc(kind[0])}</span></div>
  <div class="cv"><span class="mw">–</span><span class="un">${c.cap ? `/ ${f.int(c.cap)} MW` : "MW"}</span><span class="pct"></span></div>
  <div class="flag"${c.flag ? ` title="${c.flag}"` : ""}>${c.flag || "&nbsp;"}</div>
  <div class="cg">${ticks.map((v) => `<span class="yl${v === c.cap ? " pnl" : ""}" style="top:${y(v)}%">${f.int(v)}</span>`).join("")}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${ticks.map((v) => `<line class="${v === 0 ? "z" : v === c.cap ? "g" : "g h"}" x1="0" x2="100" y1="${y(v)}" y2="${y(v)}"/>`).join("")}
      ${full ? `<path class="pf" d="${d}V${y(0)}H0Z"/>` : ""}
      <path class="pr" d="${d}"/>
      <line class="cur" x1="0" x2="0" y1="0" y2="100" visibility="hidden"/>
    </svg></div>
  <div class="xl"><span>${xl[0]}</span><span>${xl[1]}</span><span>${xl[2]}</span></div>
</div>`;
  }).join("");

  const hiddenCap = hidden.reduce((a, s) => a + (s.capacity ?? 0), 0);
  const nopub = hidden.length
    ? `<p class="hnopub">Sans production publiée par RTE (CNR, usines connues par leurs seuls messages REMIT), ${hidden.length} sites, ${f.int(hiddenCap)} MW : ${hidden
      .map((s) => `<b>${f.esc(siteName(s.site))}</b> ${s.capacity == null ? "–" : f.int(s.capacity)} MW`).join(", ")}.</p>`
    : "";
  p.body.innerHTML = `<div class="hwall"><div class="wall-leg">${leg}</div><div class="wall">${html}</div></div>${nopub}`;

  for (const el of p.body.querySelectorAll(".cell")) {
    const c = cells[+el.dataset.k];
    c.mw = el.querySelector(".mw");
    c.pct = el.querySelector(".pct");
    c.cur = el.querySelector(".cur");
  }
  const grpEls = [...p.body.querySelectorAll(".lp")];

  const show = (i) => {
    const idx = i ?? n - 1;
    const x = ((idx / (n - 1)) * 100).toFixed(2);
    let gen = 0, pump = 0;
    const sums = {};
    for (const c of cells) {
      const v = i == null ? c.last : c.vals[idx];
      c.mw.textContent = v == null ? "–" : f.int(v);
      c.mw.classList.toggle("pump", v != null && v < 0);
      c.pct.classList.toggle("pump", v != null && v < 0);
      c.pct.textContent = v == null ? "" : v < 0 ? "pompage" : c.cap ? `${Math.round((100 * v) / c.cap)} %` : "";
      if (i == null) c.cur.setAttribute("visibility", "hidden");
      else { c.cur.setAttribute("x1", x); c.cur.setAttribute("x2", x); c.cur.setAttribute("visibility", "visible"); }
      if (v > 0) gen += v; else if (v < 0) pump -= v;
      const g = (sums[c.s.type] ??= { gen: 0, pump: 0 });
      if (v > 0) g.gen += v; else if (v < 0) g.pump -= v;
    }
    for (const el of grpEls) {
      const s = sums[el.dataset.g];
      el.querySelector(".gv").innerHTML = s ? `<b>${f.int(s.gen)}</b> MW${s.pump ? `, pompage ${f.int(s.pump)} MW` : ""}` : "";
    }
    p.readout.innerHTML = `${i == null ? "Dernière heure publiée" : "Curseur"} <b>${f.dateTime(times[idx])}</b> production <b>${f.int(gen)} MW</b>, pompage <b>${f.int(pump)} MW</b>${i == null ? " ; survoler une courbe pour remonter le temps" : ""}`;
  };
  const w = p.body.querySelector(".wall");
  w.addEventListener("pointermove", (e) => {
    const svg = e.target.closest?.(".cg svg");
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    show(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (n - 1)));
  });
  w.addEventListener("pointerleave", () => show(null));
  show(null);
}

// --- Hydraulique régionale en direct -------------------------------------------------------------------------------

const Q15 = 15 * 60000;

function renderRegional(p, signal, st) {
  let region = /^\d{2}$/.test(query().region ?? "") ? query().region : "84";
  let hours = ["24", "72", "168"].includes(query().regional) ? query().regional : "24";
  const sel = h('<select class="ctl-select" aria-label="Région"></select>');
  let names = { 84: "Auvergne-Rhône-Alpes" };
  const fill = (list) => {
    for (const r of list) names[r.code] = r.name;
    const codes = [...new Set([region, ...Object.keys(names)])];
    sel.innerHTML = codes.map((c) => [c, names[c] ?? `région ${c}`]).sort((a, b) => a[1].localeCompare(b[1], "fr"))
      .map(([c, l]) => `<option value="${f.esc(c)}"${c === region ? " selected" : ""}>${f.esc(l)}</option>`).join("");
  };
  fill([]);
  sel.addEventListener("change", () => { region = sel.value; setQuery({ region: region === "84" ? null : region }); draw(); });
  const tools = h('<div class="tools"></div>');
  tools.append(sel, choice("Fenêtre régionale", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ regional: v === "24" ? null : v }); draw(); }));
  p.tools.append(tools);
  const draw = () => load(p.body, () => get("hydro/regional", { region, hours }, signal), (res) => {
    st.reset();
    const d = res.data ?? {};
    fill(d.regions ?? []);
    const name = d.name ?? names[region] ?? `région ${region}`;
    p.note.textContent = `${name}, MW, pas de 15 min`;
    const times = (d.times ?? []).map(t);
    const hyd = d.hydraulique ?? [], pump = d.pompage ?? [];
    p.el.querySelector(".legend")?.remove();
    if (res.meta?.collected === false || !times.length) return empty(p.body, "Collecte en cours.", "Les données temps réel de cette région ne sont pas encore chargées.");
    // Le pompage arrive déjà négatif (consommation des STEP).
    const [lo] = f.extent(pump, 0, 0);
    const [, hi] = f.extent(hyd, 0, 0);
    const mw = (v) => `${f.int(v)} MW`;
    let li = times.length - 1;
    while (li > 0 && hyd[li] == null && pump[li] == null) li--;
    const idle = `Dernier quart d’heure <b>${f.dateTime(times[li])}</b> hydraulique <b>${hyd[li] == null ? "–" : mw(hyd[li])}</b> pompage <b>${pump[li] == null ? "–" : mw(pump[li])}</b> ; survoler pour lire`;
    p.el.append(h('<div class="legend"><span><i class="sw ln" style="--c: var(--color-series)"></i>Production hydraulique (MW)</span><span><i class="sw ln" style="--c: var(--hydro-step)"></i>Pompage des STEP (MW, vers le bas)</span><span>RTE éCO2mix régional temps réel, 15 min ; inclut toutes les centrales de la région, pas seulement celles de plus de 100 MW</span></div>'));
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(timeChart(p.body.firstChild, {
      x0: times[0], x1: times.at(-1) + Q15, yMin: lo < 0 ? lo * 1.08 : 0, yMax: Math.max(1, hi) * 1.05, height: 200, yFmt: f.int,
      refs: lo < 0 ? [{ v: 0 }] : [],
      series: [
        { points: times.map((x, i) => [x, hyd[i] ?? null]), cls: "s1", color: "var(--color-series)", label: "hydraulique", fmt: mw },
        { points: times.map((x, i) => [x, pump[i] ?? null]), cls: "s1", color: "var(--hydro-step)", label: "pompage", fmt: mw },
      ],
      readout: p.readout, tFmt: f.dateTime, idle, ariaLabel: `Production hydraulique et pompage, ${name}`,
    }));
  }, { signal });
  draw();
}

// --- Carte et tableau des installations ----------------------------------------------------------------------------

const mapH = (hh) => Math.max(320, Math.min(hh, Math.round((document.documentElement.clientWidth - 32) * 0.95)));

function renderMap(p, tp, installs, signal, st) {
  const hidden = new Set();
  const legend = h('<div class="cleg" role="group" aria-label="Technologies affichées"></div>');
  p.el.append(legend);
  let data = [], view = null;
  const grid = new HitGrid(12);
  const colors = {};

  const pointsLayer = (ctx, vw) => {
    grid.clear();
    const max = data[0]?.mw || 1;
    const k = (20 / Math.sqrt(max)) * Math.max(1, 14 / vw.span) ** 0.75;
    const paper = rgba(token(p.el, "--color-paper"), 0.9);
    ctx.lineWidth = 0.75;
    data.forEach((d, i) => {
      if (hidden.has(d.technology) || d.lat == null || d.lon == null || !(d.mw > 0)) return;
      const x = vw.x(d.lon), y = vw.y(d.lat);
      if (x < -30 || y < -30 || x > vw.w + 30 || y > vw.h + 30) return;
      const r = Math.max(2, Math.sqrt(d.mw) * k); // surface proportionnelle aux MW
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = colors[d.technology];
      ctx.fill();
      ctx.strokeStyle = paper;
      ctx.stroke();
      grid.add(x, y, i);
    });
  };
  const hover = (vw, x, y) => {
    const i = grid.nearest(x, y, 14);
    if (i < 0) return null;
    const d = data[i];
    return `<b>${f.esc(siteName(d.label || d.name))}</b> ${f.esc(d.commune ?? "")}${d.departement ? ` (${f.esc(d.departement)})` : ""} <b>${f.int(d.mw)} MW</b> ${f.esc(techOf(d.technology)[0])}, productible <b>${d.gwh_year == null ? "–" : f.int(d.gwh_year)} GWh/an</b>`;
  };
  legend.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const k = b.dataset.c;
    hidden.has(k) ? hidden.delete(k) : hidden.add(k);
    b.setAttribute("aria-pressed", !hidden.has(k));
    view?.redraw();
  });

  load(p.body, () => Promise.all([installs(), countries()]), ([res, rings]) => {
    data = (res.data ?? []).slice().sort((a, b) => (b.mw ?? 0) - (a.mw ?? 0)); // grands cercles dessous
    if (!data.length) { legend.innerHTML = ""; return empty(p.body, "Aucune installation dans le registre."); }
    const techs = [...new Set(data.map((d) => d.technology))].sort((a, b) => Object.keys(TECH).indexOf(a) - Object.keys(TECH).indexOf(b));
    for (const k of techs) colors[k] = rgba(token(p.el, techOf(k)[1]), 0.8);
    const tot = {};
    for (const d of data) tot[d.technology] = (tot[d.technology] ?? 0) + (d.mw ?? 0);
    legend.innerHTML = techs.map((k) => `<button type="button" data-c="${f.esc(k)}" aria-pressed="true"><i class="sw" style="background: var(${techOf(k)[1]})"></i>${f.esc(techOf(k)[0])} <span>${f.dec1((tot[k] ?? 0) / 1000)} GW</span></button>`).join("");
    p.note.textContent = `registre ODRÉ, ${f.int(data.length)} installations de 50 MW et plus, surface des cercles proportionnelle à la puissance`;
    st.reset();
    view = mapView(p.body, {
      bbox: [-4.8, 42.2, 8.4, 51.1], height: mapH(560), minSpan: 0.3, maxSpan: 40,
      layers: [
        countriesLayer(rings, { fill: () => token(p.el, "--color-paper-3"), stroke: () => token(p.el, "--color-ink-rule") }),
        pointsLayer,
      ],
      hover, readout: p.readout, idle: "Survoler un cercle pour lire l’installation ; molette ou boutons pour zoomer, glisser pour déplacer.",
      ariaLabel: "Carte des installations hydrauliques de 50 MW et plus",
    });
    st.add(() => view.destroy());
  }, { signal });

  // Tableau triable des mêmes installations.
  const COLS = [
    ["label", "Nom", false], ["commune", "Commune", false], ["departement", "Département", false],
    ["technology", "Technologie", false], ["mw", "MW", true], ["gwh_year", "GWh/an", true],
  ];
  let sort = { k: "mw", desc: true };
  let rows = [];
  const draw = () => {
    if (!rows.length) return empty(tp.body, "Aucune installation dans le registre.");
    const { k, desc } = sort;
    const num = COLS.find((c) => c[0] === k)[2];
    const val = (d) => (k === "label" ? siteName(d.label || d.name) : k === "technology" ? techOf(d.technology)[0] : d[k]);
    const sorted = rows.slice().sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va == null || va === "") return vb == null || vb === "" ? 0 : 1; // absents en dernier
      if (vb == null || vb === "") return -1;
      const c = num ? va - vb : String(va).localeCompare(String(vb), "fr", { numeric: true });
      return desc ? -c : c;
    });
    tp.body.innerHTML = `<div class="tbl-wrap hscroll"><table class="tbl dense"><thead><tr>${COLS
      .map(([c, l, isNum]) => `<th${isNum ? ' class="num"' : ""}${c === k ? ` aria-sort="${desc ? "descending" : "ascending"}"` : ""}><button type="button" class="sort" data-k="${c}">${l}${c === k ? (desc ? " ↓" : " ↑") : ""}</button></th>`)
      .join("")}</tr></thead><tbody>${sorted
      .map((d) => {
        const [tl, tc] = techOf(d.technology);
        return `<tr><td title="${f.esc(d.name)}">${f.esc(siteName(d.label || d.name))}</td><td>${f.esc(d.commune ?? "")}</td><td>${f.esc(d.departement ?? "")}</td><td><span class="tag ht" style="--pc: var(${tc})">${f.esc(tl)}</span></td><td class="num">${f.int(d.mw)}</td><td class="num">${d.gwh_year == null ? "–" : f.int(d.gwh_year)}</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
  };
  tp.body.addEventListener("click", (e) => {
    const b = e.target.closest("button.sort");
    if (!b) return;
    const k = b.dataset.k;
    sort = sort.k === k ? { k, desc: !sort.desc } : { k, desc: COLS.find((c) => c[0] === k)[2] };
    draw();
    tp.body.querySelector(`button.sort[data-k="${k}"]`)?.focus();
  });
  load(tp.body, installs, (res) => {
    rows = res.data ?? [];
    const mw = rows.reduce((s, d) => s + (d.mw ?? 0), 0);
    tp.note.textContent = `${f.int(rows.length)} installations, ${f.dec1(mw / 1000)} GW ; cliquer un en-tête pour trier`;
    draw();
  }, { signal, rows: 10 });
}

// --- STEP et prix --------------------------------------------------------------------------------------------------

const STEP_PERIODS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365]];
const BOTH_WAYS = Date.parse("2024-12-19T00:00:00+01:00"); // avant : un seul sens publié par heure

function renderStep(p, signal, st) {
  let period = STEP_PERIODS.some(([k]) => k === query().step) ? query().step : "7j";
  const fr = freeRange();
  if (!fr) p.tools.append(choice("Période", STEP_PERIODS.map(([k, l]) => [k, l]), period, (v) => { period = v; setQuery({ step: v === "7j" ? null : v }); draw(); }));
  const draw = () => {
    st.reset();
    // Fin arrondie à l'heure suivante : URL stable d'un affichage à l'autre, donc servie par le cache de l'API.
    const now = Math.ceil(Date.now() / 3600000) * 3600000;
    const from = fr ? fr.from : new Date(now - STEP_PERIODS.find(([k]) => k === period)[2] * DAY);
    const to = fr ? fr.to : new Date(now);
    // Durée réelle (pas fr.days arrondi) : une plage de 400 jours qui traverse un changement d'heure fait 400 j ± 1 h.
    if (fr && fr.to - fr.from > 400 * DAY) {
      p.note.textContent = `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}`;
      return empty(p.body, "Période trop longue pour ce panneau.", "400 jours au plus : raccourcir la période libre.");
    }
    load(p.body, () => get("hydro/step", { from: from.toISOString(), to: to.toISOString() }, signal), (res) => {
      const d = res.data ?? {};
      const times = (d.times ?? []).map(t);
      if (!times.length) { p.el.querySelector(".legend")?.remove(); return empty(p.body, "Aucune donnée STEP publiée sur la période."); }
      const hourly = res.meta.step !== "day";
      const gen = d.gen ?? [], cons = d.cons ?? [], price = d.price ?? [];
      const pts = (arr, sign = 1) => times.map((x, i) => [x, arr[i] == null ? null : sign * arr[i]]);
      const nul = times.map((x) => [x, null]);
      const x0 = times[0], x1 = times.at(-1) + (hourly ? HOUR : DAY);
      const mw = (v) => `${f.int(v)} MW`;
      const eur = (v) => `${f.dec1(v)} €/MWh`;
      const partial = x0 < BOTH_WAYS;
      p.note.textContent = `${fr ? `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}` : `${STEP_PERIODS.find(([k]) => k === period)[1]} glissants`}, ${hourly ? "moyennes horaires" : "moyennes journalières"}, France${partial ? " ; avant le 19/12/2024 ENTSO-E ne publie qu’un sens par heure (quasi solde net)" : ""}`;
      const [, gMax] = f.extent(gen, 0, 0);
      const [, cMax] = f.extent(cons, 0, 0);
      const [pLo, pHi] = f.extent(price, 0, 0);
      // Lecture commune : chaque graphique porte aussi les valeurs de l'autre (séries non tracées, lues par « own »).
      const flowSeries = [
        { points: pts(gen), cls: "s1", color: "var(--color-series)", label: "turbinage", fmt: mw },
        { points: pts(cons, -1), cls: "s1", color: "var(--hydro-step)", label: "pompage", fmt: mw, own: cons },
        { points: nul, label: "prix", fmt: eur, own: price },
      ];
      const priceSeries = [
        { points: nul, label: "turbinage", fmt: mw, own: gen },
        { points: nul, label: "pompage", fmt: mw, own: cons },
        { points: pts(price), cls: "s1", color: "var(--color-ink-2)", label: "prix", fmt: eur },
      ];
      p.el.querySelector(".legend")?.remove();
      p.el.append(h(`<div class="legend"><span><i class="sw ln" style="--c: var(--color-series)"></i>Turbinage (MW)</span><span><i class="sw ln" style="--c: var(--hydro-step)"></i>Pompage (MW, vers le bas)</span><span><i class="sw ln" style="--c: var(--color-ink-2)"></i>Prix day-ahead France (€/MWh)</span></div>`));
      p.body.innerHTML = `<div class="hchart-lbl">Turbinage et pompage, MW</div><div class="pb chart" data-c="flow"></div><div class="hchart-lbl">Prix day-ahead, €/MWh</div><div class="pb chart" data-c="price"></div>
        <div class="hsub" data-c="hsub"></div><div class="pb chart" data-c="heat"></div>`;
      const tFmt = hourly ? f.dateTime : f.date;
      // Dernier pas où le turbinage ou le pompage est publié (le prix du jour suivant arrive avant).
      let li = times.length - 1;
      while (li > 0 && gen[li] == null && cons[li] == null) li--;
      const idle = `Dernier pas <b>${tFmt(times[li])}</b> turbinage <b>${gen[li] == null ? "–" : mw(gen[li])}</b> pompage <b>${cons[li] == null ? "–" : mw(cons[li])}</b> prix <b>${price[li] == null ? "–" : eur(price[li])}</b> ; survoler pour lire`;
      st.add(timeChart(p.body.querySelector('[data-c="flow"]'), {
        x0, x1, yMin: -Math.max(1, cMax) * 1.05, yMax: Math.max(1, gMax) * 1.05, height: 200, yFmt: f.int, refs: [{ v: 0 }],
        series: flowSeries, readout: p.readout, tFmt, idle, ariaLabel: "Turbinage et pompage des STEP",
      }));
      st.add(timeChart(p.body.querySelector('[data-c="price"]'), {
        x0, x1, yMin: Math.min(0, pLo) * 1.05, yMax: Math.max(1, pHi) * 1.05, height: 120, yFmt: f.int, refs: pLo < 0 ? [{ v: 0 }] : [],
        series: priceSeries, readout: p.readout, tFmt, idle, ariaLabel: "Prix day-ahead en France",
      }));
      const sub = p.body.querySelector('[data-c="hsub"]'), heat = p.body.querySelector('[data-c="heat"]');
      if (!hourly) {
        sub.innerHTML = "<span>Solde heure par jour : disponible jusqu’à 92 jours (au-delà, les données sont journalières).</span>";
        heat.remove();
        return;
      }
      // Carte de chaleur jour × heure de Paris du solde turbinage − pompage ; bornes symétriques.
      const cols = [], byDay = new Map();
      times.forEach((x, i) => {
        if (gen[i] == null && cons[i] == null) return;
        const key = f.parisDay(x);
        let c = byDay.get(key);
        if (!c) { c = { t: f.parisMidnight(key), label: key, v: new Array(24).fill(null), n: new Array(24).fill(0) }; byDay.set(key, c); cols.push(c); }
        // Passage à l'heure d'hiver : deux pas tombent sur 02:00, on en fait la moyenne au lieu d'écraser le premier.
        const hh = +f.hm(x).slice(0, 2), v = (gen[i] ?? 0) - (cons[i] ?? 0);
        c.v[hh] = c.n[hh] ? (c.v[hh] * c.n[hh] + v) / (c.n[hh] + 1) : v;
        c.n[hh]++;
      });
      if (!cols.length) { heat.remove(); sub.remove(); return; }
      const M = Math.max(1, f.extent(cols.flatMap((c) => c.v.filter((v) => v != null).map(Math.abs)), 1, 1)[1]);
      const net = (v) => `${f.int(Math.abs(v))} MW ${v < 0 ? "pompage net" : "turbinage net"}`;
      // Mêmes couleurs que les courbes : pompage net en --hydro-step, turbinage net en --color-series, autour d'un gris.
      const colorFn = (v) => `color-mix(in oklch, var(${v < 0 ? "--hydro-step" : "--color-series"}) ${Math.round(Math.min(1, Math.abs(v) / M) * 100)}%, var(--heat-mid))`;
      sub.innerHTML = `<span><b>Solde horaire</b> turbinage − pompage, jour × heure de Paris</span><span class="heatleg">pompage ${f.int(M)} MW<i style="background: linear-gradient(90deg, var(--hydro-step), var(--heat-mid), var(--color-series))"></i>${f.int(M)} MW turbinage</span>`;
      st.add(heatmap(heat, {
        cols, rows: Array.from({ length: 24 }, (_, i) => i), values: cols.map((c) => c.v), min: -M, max: M, colorFn, idle,
        height: 230, fmt: net, colFmt: (c) => f.day(c.t), rowFmt: (r) => `${r} h`, readout: p.readout,
        ariaLabel: "Solde horaire des STEP par jour et par heure",
      }));
    }, { signal });
  };
  draw();
}

// --- Hydraulicité --------------------------------------------------------------------------------------------------

const YTYPES = [["total", "total"], ["fil", "fil de l’eau"], ["lac", "lac"], ["step", "STEP"]];

function renderYearly(p, yearly, signal, st) {
  let what = YTYPES.some(([k]) => k === query().hydraulicite) ? query().hydraulicite : "total";
  p.tools.append(choice("Type", YTYPES, what, (v) => { what = v; setQuery({ hydraulicite: v === "total" ? null : v }); draw(); }));
  const draw = () => load(p.body, yearly, (r) => {
    st.reset();
    const d = r.data ?? {};
    const col = (d.columns ?? []).indexOf(what);
    const keys = Object.keys(d.years ?? {}).sort().filter((y) => d.years[y]?.length);
    if (col < 0 || !keys.length) return empty(p.body, "Cumul annuel pas encore calculé.");
    const cur = keys.at(-1);
    const base = f.parisMidnight(`${cur}-01-01`);
    const n = keys.length;
    const twh = (v) => f.dec1(v / 1000);
    const series = keys.map((y, i) => ({
      label: y,
      color: y === cur ? "var(--color-ink)" : `color-mix(in oklch, var(--ord-hi) ${Math.round((100 * i) / Math.max(1, n - 2))}%, var(--ord-lo))`,
      cls: y === cur ? "s1 thick" : "s1",
      fmt: twh,
      points: d.years[y].filter((x) => x[col] != null).map((x) => [base + (x[0] - 1) * DAY, x[col]]),
    })).filter((s) => s.points.length);
    if (!series.length) { p.el.querySelector(".legend")?.remove(); return empty(p.body, "Cumul annuel pas encore calculé."); }
    const curS = series.find((s) => s.label === cur);
    const lastDoy = d.years[cur].at(-1)[0];
    const prevAt = d.years[String(+cur - 1)]?.find((x) => x[0] === lastDoy)?.[col];
    const label = YTYPES.find(([k]) => k === what)[1];
    p.note.textContent = `TWh cumulés depuis le 1er janvier, ${label}, ${keys[0]}–${cur}`;
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend"><span><i class="sw ln" style="--c: var(--color-ink)"></i>${cur}</span><span><i class="sw" style="background: linear-gradient(90deg, var(--ord-lo), var(--ord-hi))"></i>${keys[0]} à ${+cur - 1}, du plus ancien (atténué) au plus récent</span></div>`));
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(timeChart(p.body.firstChild, {
      x0: base, x1: base + 366 * DAY, height: 240, yFmt: (v) => f.int(v / 1000), series, readout: p.readout, tFmt: f.day,
      idle: curS ? `${cur} au ${f.day(curS.points.at(-1)[0])} <b>${twh(curS.points.at(-1)[1])} TWh</b>${prevAt != null ? ` ; ${+cur - 1} à la même date <b>${twh(prevAt)} TWh</b>` : ""}` : "&nbsp;",
      ariaLabel: "Production hydraulique cumulée depuis le 1er janvier, par année",
    }));
  }, { signal });
  draw();
}

// --- Réservoirs ----------------------------------------------------------------------------------------------------

function renderReservoirs(p, resFR, signal, st) {
  let country = /^[A-Z]{2}$/.test(query().reservoir ?? "") ? query().reservoir : "FR";
  const sel = h('<select class="ctl-select" aria-label="Pays"></select>');
  p.tools.append(sel);
  const fill = (list) => {
    const codes = [...new Set(["FR", country, ...list.map((c) => c.code)])];
    const opts = codes.map((c) => [c, regionName(c)]).sort((a, b) => (a[0] === "FR" ? -1 : b[0] === "FR" ? 1 : a[1].localeCompare(b[1], "fr")));
    sel.innerHTML = opts.map(([c, l]) => `<option value="${f.esc(c)}"${c === country ? " selected" : ""}>${f.esc(l)}</option>`).join("");
  };
  fill([]);
  sel.addEventListener("change", () => { country = sel.value; setQuery({ reservoir: country === "FR" ? null : country }); draw(); });
  const draw = () => load(p.body, () => (country === "FR" ? resFR() : get("hydro/reservoirs", { countries: country }, signal)), (r) => {
    st.reset();
    const list = r.data?.countries ?? [];
    fill(list);
    const s = r.data?.series?.[country] ?? {};
    const keys = Object.keys(s.years ?? {}).sort().filter((y) => s.years[y]?.length);
    const name = regionName(country);
    if (!keys.length) {
      p.note.textContent = `${name}, stock hebdomadaire ENTSO-E`;
      p.el.querySelector(".legend")?.remove();
      const have = list.map((c) => regionName(c.code)).join(", ");
      return empty(p.body, "Collecte en cours.", `Les stocks hebdomadaires de ce pays ne sont pas encore chargés.${have ? ` Déjà disponibles : ${f.esc(have)}.` : ""}`);
    }
    const thisYear = f.parisDay().slice(0, 4);
    const cur = keys.includes(thisYear) ? thisYear : keys.at(-1);
    const prev = keys.includes(String(+cur - 1)) ? String(+cur - 1) : null;
    const base = f.parisMidnight(`${thisYear}-01-01`);
    const x = (w) => base + ((w - 1) * 7 + 3) * DAY; // milieu de la semaine ISO
    const gwh = (v) => `${f.int(v / 1000)} GWh`;
    const stats = s.stats ?? [];
    const years = s.complete_years ?? [];
    const span = years.length > 1 ? `${years[0]}–${years.at(-1)}` : String(years[0] ?? "");
    const series = [];
    if (stats.length) series.push({ points: stats.map(([w, , m]) => [x(w), m]), cls: "a3", label: `moy. ${span}`, fmt: gwh });
    if (prev) series.push({ points: s.years[prev].map(([w, v]) => [x(w), v]), cls: "s2", label: prev, fmt: gwh });
    series.push({ points: s.years[cur].map(([w, v]) => [x(w), v]), cls: "s1 thick", label: cur, fmt: gwh });
    const last = s.years[cur].at(-1);
    p.note.textContent = `${name}, GWh stockés, semaines ISO${r.meta?.collected === false ? ", collecte en cours" : ""}`;
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend"><span><i class="sw line"></i>${cur}</span>${prev ? `<span><i class="sw line2"></i>${prev}</span>` : ""}${stats.length ? `<span><i class="sw a3"></i>moyenne ${span}</span><span><i class="sw band"></i>plage min–max ${span}</span>` : "<span>moyenne et plage : pas encore d’année complète</span>"}</div>`));
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(timeChart(p.body.firstChild, {
      x0: base, x1: base + 366 * DAY, height: 240, yFmt: (v) => f.int(v / 1000), series,
      band: stats.length ? { points: stats.map(([w, lo, , hi]) => [x(w), lo, hi]) } : null,
      readout: p.readout, tFmt: (tt) => `semaine ${Math.floor((tt - base) / (7 * DAY)) + 1}`,
      idle: `${cur}, semaine ${last[0]} <b>${gwh(last[1])}</b>`,
      ariaLabel: "Stock des réservoirs hydrauliques par semaine",
    }));
  }, { signal });
  draw();
}

// --- Indisponibilités ----------------------------------------------------------------------------------------------

function renderOutages(p, outages, signal) {
  let scope = query().indispo === "en-cours" ? "en-cours" : "toutes";
  let term = "", limit = 50, data = [];
  const search = h('<input class="ctl-select" type="search" placeholder="site, groupe, motif" aria-label="Filtrer les indisponibilités">');
  const tools = h('<div class="tools"></div>');
  tools.append(search, choice("Étendue", [["toutes", "en cours et à venir"], ["en-cours", "en cours"]], scope, (v) => { scope = v; setQuery({ indispo: v === "toutes" ? null : v }); limit = 50; show(); }));
  p.tools.append(tools);
  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { term = search.value.trim().toLowerCase(); limit = 50; show(); }, 150); });
  signal.addEventListener("abort", () => clearTimeout(timer));
  const remark = (m) => (m.remarks || "").split(" --- ")[0].trim();
  const show = () => {
    let rows = scope === "en-cours" ? data.filter((m) => m.ongoing) : data;
    if (term) rows = rows.filter((m) => `${m.site} ${siteName(m.site)} ${m.unit} ${f.outageReason(m.reason)} ${KINDS[m.kind]?.[0] ?? ""} ${m.remarks ?? ""}`.toLowerCase().includes(term));
    p.note.textContent = `${f.int(rows.length)} message${rows.length > 1 ? "s" : ""} REMIT, dernière version, du plus proche retour au plus lointain`;
    if (!rows.length) return empty(p.body, "Aucune indisponibilité pour ce filtre.");
    const shown = rows.slice(0, limit);
    p.body.innerHTML = `<div class="tbl-wrap"><table class="tbl dense"><thead><tr><th>Site</th><th>Groupe</th><th>Centrale</th><th>Début</th><th>Fin</th><th class="num">Durée</th><th class="num">Dispo. MW</th><th class="num">Capacité</th><th>Motif</th><th>Remarques</th></tr></thead><tbody>${shown
      .map((m) => {
        const s = t(m.start), e = t(m.end), r = remark(m);
        return `<tr${m.ongoing ? "" : ' class="muted"'}><td class="nw">${f.esc(siteName(m.site))}</td><td class="nw">${f.esc(siteName(m.unit))}</td><td>${kindTag(m.kind)}</td><td class="num">${f.dateTime(s)}</td><td class="num">${f.dateTime(e)}</td><td class="num">${f.duration(e - s)}</td><td class="num">${f.int(m.available)}</td><td class="num">${f.int(m.capacity)}</td><td>${m.type && m.type !== "PLANNED" ? '<span class="tag forced">fortuit</span> ' : ""}${f.esc(f.outageReason(m.reason))}</td><td class="wrap">${r ? `<div class="clamp" title="${f.esc(r)}">${f.esc(r)}</div>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div>${shown.length < rows.length ? `<div class="pb"><button class="btn" type="button">Afficher ${f.int(Math.min(rows.length - shown.length, 200))} de plus (${f.int(rows.length - shown.length)} restants)</button></div>` : ""}`;
    p.body.querySelector(".pb .btn")?.addEventListener("click", () => { limit += 200; show(); });
  };
  load(p.body, outages, (r) => {
    // Tri par fin (instants, les décalages +01:00 et +02:00 se mélangent), en cours d'abord à fin égale.
    data = (r.data ?? []).slice().sort((a, b) => (Date.parse(a.end) || Infinity) - (Date.parse(b.end) || Infinity) || (b.ongoing - a.ongoing));
    show();
  }, { signal, rows: 8 });
}
