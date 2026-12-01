// Cartes : capacités de production en France (registre ODRÉ), facteurs de charge éolien et solaire (ERA5),
// éoliennes OpenStreetMap colorées par le facteur de charge de l'heure ; séries ENTSO-E sous les cartes.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { readArrow } from "../lib/map-arrow.js";
import { cfText, colorize, rasterFrame, rasterLayer, sample, STATIC } from "../lib/map-raster.js";
import { colorRamp, countriesLayer, HitGrid, mapView, prepareCountries, rgba, token } from "../lib/map.js";
import { choice, freeRange, h, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const TABS = [["capacites", "Capacités en France"], ["facteurs", "Facteurs de charge"], ["eoliennes", "Éoliennes"]];
// Classes ODRÉ dans l'ordre de l'API (maps/capacities.types) : libellé, token de couleur.
const CLASSES = {
  NUCLE: ["Nucléaire", "--fuel-nucleaire"], HYDLQ: ["Hydraulique", "--fuel-hydraulique"], STOCK: ["Stockage", "--fuel-autres"],
  EOLIE: ["Éolien", "--fuel-eolien"], SOLAI: ["Solaire", "--fuel-solaire"], BIOEN: ["Bioénergies", "--fuel-bio"],
  THERM: ["Thermique fossile", "--fuel-gaz"], MARIN: ["Énergies marines", "--color-muted"], GEOTH: ["Géothermie", "--color-muted"],
  AUTRE: ["Autres", "--color-muted"],
};
const COUNTRIES = ["AL", "AT", "BA", "BE", "BG", "CH", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GE", "GR", "HR", "HU", "IE", "IT", "LT", "LV", "MD", "ME", "MK", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "UA", "XK"];
const TYPES = [["wind_onshore", "éolien terrestre"], ["wind_offshore", "éolien en mer"], ["solar", "solaire"]];
const WINDOWS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["92j", "92 j", 92]];
// 12 pays (x 3 filières) ou 12 unités : 6 couleurs, et le motif du trait change pour le second groupe de 6.
const MAX_SERIES = 12;
const MOTIFS = ["", " zdash", " zdot", " zmix", " zlong", " zsparse"];
// Hauteur de carte : celle demandée sur grand écran, à peu près carrée sur téléphone.
const mapH = (h) => Math.max(320, Math.min(h, Math.round((document.documentElement.clientWidth - 32) * 0.95)));

let countriesP = null; // contours Natural Earth, chargés une fois
function countries() {
  countriesP ??= fetch(`${STATIC}ne_50m_admin_0_countries.geojson`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(prepareCountries)
    .catch((e) => { countriesP = null; console.warn("contours de pays indisponibles", e); return []; });
  return countriesP;
}
let turbinesP = null;
function turbines() {
  turbinesP ??= fetch(`${STATIC}osm_wind_turbines.pbf`)
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then(readArrow)
    .catch((e) => { turbinesP = null; throw e; });
  return turbinesP;
}

// Légende de rampe en six cases (classes de 0 à 100 %), teintes tirées des tokens --cf-<filière>-lo/hi.
function rampSteps(kind) {
  const cells = Array.from({ length: 6 }, (_, i) => `<b style="background: color-mix(in oklch, var(--cf-${kind}-hi) ${Math.round((100 * i) / 5)}%, var(--cf-${kind}-lo))"></b>`);
  return `<i class="ramp" aria-hidden="true">${cells.join("")}</i>`;
}

// Période libre : remplace la fenêtre des courbes de production (la carte garde son jour et son heure).
export const FREE_RANGE = true;

// Bornes des courbes : période libre si elle est posée, sinon fenêtre finissant au jour affiché par la carte.
function span(end, win) {
  const fr = freeRange();
  if (fr) return { from: fr.from, to: fr.to };
  if (end == null) return null;
  const days = WINDOWS.find(([k]) => k === win)[2];
  return { from: new Date(end + DAY - days * DAY), to: new Date(end + DAY) };
}
const STEP_NOTE = { "publié": "MW au pas publié", heure: "MW, moyennes horaires", jour: "MW, moyennes journalières" };

export async function render(app, { signal }) {
  document.title = "Cartes, energy";
  const q = query();
  let tab = TABS.some(([k]) => k === q.carte) ? q.carte : "capacites";
  const head = h('<div class="title"><h1>Cartes</h1><p>Capacités de production, facteurs de charge éolien et solaire, éoliennes.</p></div>');
  const tabs = choice("Carte", TABS, tab, (v) => { tab = v; setQuery({ carte: v }); show(); });
  tabs.classList.add("ctabs");
  const slot = h('<div class="cartes"></div>');
  app.append(head, tabs, slot);

  let cleanup = [];
  signal?.addEventListener("abort", () => cleanup.forEach((c) => c()));
  function show() {
    cleanup.forEach((c) => c());
    cleanup = [];
    slot.replaceChildren();
    const on = (fn) => cleanup.push(fn);
    if (tab === "capacites") capacitiesTab(slot, signal, on);
    else if (tab === "facteurs") factorsTab(slot, signal, on);
    else turbinesTab(slot, signal, on);
  }
  show();
}

// --- Capacités en France (Production capacities) ----------------------------------------------------------------

function capacitiesTab(slot, signal, on) {
  const q = query();
  let year = /^\d{4}$/.test(q.annee ?? "") ? +q.annee : 2023;
  let size = q.taille === "production" ? "production" : "capacite";
  let scale = Number(q.echelle) > 0 ? Math.min(4, Number(q.echelle)) : 1;
  const hidden = new Set((q.masquer ?? "").split(",").filter((x) => x in CLASSES));

  const p = panel({ title: "Capacités de production en France", note: "registre ODRÉ, une unité ou un groupe d’installations par point" });
  const years = [2023, 2022, 2021, 2020, 2019, 2018, 2017].map((y) => [String(y), y === 2023 ? "12 derniers mois" : String(y)]);
  const tools = h('<div class="ctools"></div>');
  tools.append(
    choice("Année du registre", years, String(year), (v) => { year = +v; setQuery({ annee: v }); fetchYear(); }),
    choice("Taille des cercles", [["capacite", "capacité"], ["production", "production annuelle"]], size, (v) => { size = v; setQuery({ taille: v === "capacite" ? null : v }); order(); view?.redraw(); }),
  );
  const range = h(`<label class="crange">échelle <input type="range" min="0.5" max="4" step="0.25" value="${scale}" aria-label="Échelle des cercles"></label>`);
  range.querySelector("input").addEventListener("input", (e) => { scale = +e.target.value; setQuery({ echelle: scale === 1 ? null : scale }); view?.redraw(); });
  tools.append(range);
  p.tools.append(tools);
  const legend = h('<div class="cleg" role="group" aria-label="Filières affichées"></div>');
  p.el.append(legend);
  slot.append(p.el);

  let data = null, names = null, view = null, idx = [];
  const grid = new HitGrid(12);
  const colors = {};

  const order = () => {
    if (!data) return;
    const v = size === "capacite" ? data.mw : data.gwh;
    idx = data.lon.map((_, i) => i).filter((i) => v[i] > 0).sort((a, b) => v[b] - v[a]); // grands cercles dessous
  };

  const pointsLayer = (ctx, vw) => {
    grid.clear();
    if (!data) return;
    const v = size === "capacite" ? data.mw : data.gwh;
    const k = (22 / Math.sqrt(v[idx[0]] || 1)) * scale * Math.max(1, 24 / vw.span) ** 0.75;
    const paper = rgba(token(slot, "--color-paper"), 0.9);
    ctx.lineWidth = 0.6;
    for (const i of idx) {
      const cls = data.types[data.type[i]];
      if (hidden.has(cls)) continue;
      const x = vw.x(data.lon[i]), y = vw.y(data.lat[i]);
      if (x < -30 || y < -30 || x > vw.w + 30 || y > vw.h + 30) continue;
      const r = Math.max(1.2, Math.sqrt(v[i]) * k);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.fillStyle = colors[cls];
      ctx.fill();
      if (r > 3) { ctx.strokeStyle = paper; ctx.stroke(); }
      grid.add(x, y, i);
    }
  };

  const drawLegend = () => {
    const tot = {};
    data.type.forEach((ti, i) => { const c = data.types[ti]; tot[c] = (tot[c] ?? 0) + (data.mw[i] ?? 0); });
    legend.innerHTML = data.types
      .map((c) => `<button type="button" data-c="${c}" aria-pressed="${!hidden.has(c)}"><i class="sw" style="background: var(${CLASSES[c][1]})"></i>${CLASSES[c][0]} <span>${f.dec1((tot[c] ?? 0) / 1000)} GW</span></button>`)
      .join("");
  };
  legend.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const c = b.dataset.c;
    hidden.has(c) ? hidden.delete(c) : hidden.add(c);
    b.setAttribute("aria-pressed", !hidden.has(c));
    setQuery({ masquer: [...hidden].join(",") || null });
    view?.redraw();
  });

  const hover = (vw, x, y) => {
    const i = grid.nearest(x, y, 14);
    if (i < 0) return null;
    const c = data.types[data.type[i]];
    const nm = names?.[i];
    return `<b>${CLASSES[c][0]}</b> ${nm ? `${f.esc(nm.length > 90 ? `${nm.slice(0, 89)}…` : nm)} ` : ""}capacité <b>${f.dec1(data.mw[i])} MW</b> production <b>${data.gwh[i] == null ? "–" : f.int(data.gwh[i])} GWh/an</b> groupes <b>${f.int(data.groups[i])}</b> installations <b>${f.int(data.installs[i])}</b>`;
  };

  const body = p.body;
  function fetchYear() {
    load(body, () => get("maps/capacities", { year }, signal), (r) => {
      data = r.data;
      names = null;
      for (const c of data.types) colors[c] = rgba(token(slot, CLASSES[c][1]), 0.78);
      order();
      drawLegend();
      p.note.textContent = `registre ODRÉ ${year === 2023 ? "des 12 derniers mois" : `au 31/12/${year}`}, ${f.int(data.lon.length)} points`;
      countries().then((rings) => {
        view?.destroy();
        view = mapView(body, {
          bbox: [-5.2, 41.3, 9.6, 51.2], height: mapH(640), minSpan: 0.3, maxSpan: 60,
          layers: [
            countriesLayer(rings, { fill: () => token(slot, "--color-paper-3"), stroke: () => token(slot, "--color-ink-rule") }),
            pointsLayer,
          ],
          hover, readout: p.readout, idle: "Survoler un cercle pour lire l’unité ; molette ou boutons pour zoomer, glisser pour déplacer.",
          ariaLabel: "Carte des capacités de production en France",
        });
        on(() => view?.destroy());
      });
      get("maps/capacity-names", { year }, signal).then((n) => { if (n.meta.year === year) names = n.data; }).catch(() => {});
    }, { signal });
  }
  fetchYear();
}

// --- Barre de temps commune aux cartes ERA5 -----------------------------------------------------------------------

function timeBar(days, state, onChange, on) {
  const set = new Set(days);
  const el = h(`<div class="tbar">
    <button type="button" class="btn" data-a="prev" aria-label="Jour précédent">‹</button>
    <input type="date" class="ctl-select" aria-label="Jour" min="${days[0]}" max="${days.at(-1)}" value="${state.day}">
    <button type="button" class="btn" data-a="next" aria-label="Jour suivant">›</button>
    <label class="crange">heure <input type="range" min="0" max="23" step="1" value="${state.hour}" aria-label="Heure UTC"></label>
    <output class="hh"></output>
    <button type="button" class="btn" data-a="play" aria-pressed="false">lecture</button>
    <span class="tmsg" role="status"></span>
  </div>`);
  const dateIn = el.querySelector('input[type="date"]'), hourIn = el.querySelector('input[type="range"]');
  const out = el.querySelector(".hh"), msg = el.querySelector(".tmsg"), play = el.querySelector('[data-a="play"]');
  const sync = () => { dateIn.value = state.day; hourIn.value = state.hour; out.textContent = `${String(state.hour).padStart(2, "0")}:00 UTC`; };
  const step = (dir) => {
    const i = days.indexOf(state.day);
    const j = i < 0 ? days.findIndex((d) => d > state.day) : i + dir;
    if (j >= 0 && j < days.length) { state.day = days[j]; sync(); onChange(); }
  };
  el.addEventListener("click", (e) => {
    const a = e.target.closest("button")?.dataset.a;
    if (a === "prev") step(-1);
    else if (a === "next") step(1);
    else if (a === "play") toggle();
  });
  dateIn.addEventListener("change", () => {
    if (!set.has(dateIn.value)) { msg.textContent = "pas de raster ce jour-là"; dateIn.value = state.day; return; }
    msg.textContent = "";
    state.day = dateIn.value;
    sync();
    onChange();
  });
  hourIn.addEventListener("input", () => { state.hour = +hourIn.value; sync(); onChange(); });
  let timer = null;
  const toggle = () => {
    if (timer) { clearInterval(timer); timer = null; play.setAttribute("aria-pressed", "false"); play.textContent = "lecture"; return; }
    play.setAttribute("aria-pressed", "true");
    play.textContent = "pause";
    timer = setInterval(() => {
      if (state.hour < 23) { state.hour += 1; sync(); onChange(); }
      else { const i = days.indexOf(state.day); if (i >= 0 && i < days.length - 1) { state.day = days[i + 1]; state.hour = 0; sync(); onChange(); } else toggle(); }
    }, 900);
  };
  on(() => timer && clearInterval(timer));
  sync();
  return { el, message: (s) => { msg.textContent = s; } };
}

const at = (state) => Date.parse(`${state.day}T${String(state.hour).padStart(2, "0")}:00:00Z`);

// Jours disponibles et état initial (URL : jour, heure).
async function timeState(signal) {
  const r = await get("maps/cf-days", {}, signal);
  const days = r.data.days;
  const q = query();
  const day = days.includes(q.jour) ? q.jour : days.at(-1);
  const hour = Number.isInteger(+q.heure) && +q.heure >= 0 && +q.heure <= 23 ? +q.heure : 12;
  return { days, state: { day, hour } };
}

// --- Facteurs de charge éolien et solaire (Wind and solar charge factors map) -------------------------------------

function factorsTab(slot, signal, on) {
  const q = query();
  let kind = q.filiere === "solaire" ? "s" : "w";
  const p = panel({ title: "Facteur de charge horaire", note: "ERA5, modèle atlite ; éolienne de référence à 100 m, panneaux fixes", legend: "" });
  p.tools.append(choice("Filière", [["w", "éolien"], ["s", "solaire"]], kind, (v) => { kind = v; setQuery({ filiere: v === "s" ? "solaire" : null }); paint(); legendFill(); }));
  slot.append(p.el);
  const legendEl = p.el.querySelector(".legend") ?? h('<div class="legend"></div>');
  if (!legendEl.parentNode) p.el.append(legendEl);
  const legendFill = () => {
    legendEl.innerHTML = `<span class="heatleg"><span>0 %</span>${rampSteps(kind === "s" ? "solar" : "wind")}<span>100 %</span></span><span>Heures UTC. Contours : Natural Earth.</span>`;
  };
  legendFill();

  const g = productionPanel(slot, signal, on);
  let img = null, values = null, view = null, bar = null, state = null;
  const ramps = {};
  const lut = () => (ramps[kind] ??= kind === "s"
    ? colorRamp(token(slot, "--cf-solar-lo"), token(slot, "--cf-solar-hi"), 0.92)
    : colorRamp(token(slot, "--cf-wind-lo"), token(slot, "--cf-wind-hi"), 0.92));

  let seq = 0;
  async function paint() {
    const my = ++seq;
    setQuery({ jour: state.day, heure: state.hour });
    try {
      const v = await rasterFrame(state.day, kind, state.hour);
      if (my !== seq) return;
      values = v;
      img = colorize(v, lut());
      bar.message("");
      view?.redraw();
    } catch (e) {
      if (my === seq) bar.message("raster illisible (fichier absent ou format vidéo non pris en charge par le navigateur)");
    }
    g.mark(at(state));
  }

  load(p.body, () => timeState(signal), ({ days, state: s }) => {
    state = s;
    if (!days.length) { p.body.innerHTML = '<div class="state-msg"><b>Aucun raster publié.</b></div>'; return; }
    bar = timeBar(days, state, () => { paint(); g.follow(state); }, on);
    p.el.insertBefore(bar.el, p.readout);
    countries().then((rings) => {
      view = mapView(p.body, {
        bbox: [-25, 33, 45, 72], height: mapH(560), minSpan: 2, maxSpan: 360,
        layers: [
          (ctx, vw) => { ctx.fillStyle = token(slot, "--color-paper"); ctx.fillRect(0, 0, vw.w, vw.h); },
          rasterLayer(() => img),
          countriesLayer(rings, { stroke: () => rgba(token(slot, "--color-ink"), 0.55), width: 0.6 }),
        ],
        hover: (vw, x, y) => {
          if (!values) return null;
          const lon = vw.lon(x), lat = vw.lat(y), cf = sample(values, lon, lat);
          return `${f.dec1(lat)}° N ${f.dec1(lon)}° E <b>${cfText(cf)}</b> facteur de charge ${kind === "s" ? "solaire" : "éolien"}, ${f.date(Date.parse(state.day))} ${String(state.hour).padStart(2, "0")}:00 UTC`;
        },
        readout: p.readout, idle: "Survoler la carte pour lire le facteur de charge ; molette ou boutons pour zoomer.",
        ariaLabel: "Carte du facteur de charge horaire",
      });
      on(() => view.destroy());
      paint();
    });
    g.follow(state);
  }, { signal });
}

// Série « Production per type » : pays x filières choisis, fenêtre se terminant au jour affiché sur la carte.
function productionPanel(slot, signal, on) {
  const q = query();
  let picked = (q.pays ?? "FR").split(",").filter((c) => COUNTRIES.includes(c)).slice(0, MAX_SERIES);
  if (!picked.length) picked = ["FR"];
  let types = (q.types ?? "wind_onshore,solar").split(",").filter((x) => TYPES.some(([k]) => k === x));
  if (!types.length) types = ["wind_onshore", "solar"];
  let win = WINDOWS.some(([k]) => k === q.fenetre) ? q.fenetre : "7j";
  const p = panel({ title: "Production par pays et filière", note: "ENTSO-E, MW au pas publié" });
  const tools = h('<div class="ctools"></div>');
  const sel = h(`<select class="ctl-select" aria-label="Ajouter un pays"><option value="">ajouter un pays</option>${COUNTRIES.map((c) => `<option>${c}</option>`).join("")}</select>`);
  const chips = h('<span class="chips"></span>');
  const typeBox = h(`<span class="choice" role="group" aria-label="Filières">${TYPES.map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${types.includes(k)}">${l}</button>`).join("")}</span>`);
  tools.append(chips, sel, typeBox, choice("Fenêtre", WINDOWS.map(([k, l]) => [k, l]), win, (v) => { win = v; setQuery({ fenetre: v === "7j" ? null : v }); draw(); }));
  p.tools.append(tools);
  slot.append(p.el);
  const msg = (s) => { p.note.textContent = s; };

  const drawChips = () => {
    chips.innerHTML = picked.map((c) => `<button type="button" class="chip" data-c="${c}" aria-label="Retirer ${c}">${c} ×</button>`).join("");
  };
  chips.addEventListener("click", (e) => {
    const c = e.target.closest("button")?.dataset.c;
    if (!c || picked.length === 1) return;
    picked = picked.filter((x) => x !== c);
    setQuery({ pays: picked.join(",") });
    drawChips();
    draw();
  });
  sel.addEventListener("change", () => {
    const c = sel.value;
    sel.value = "";
    if (!c || picked.includes(c)) return;
    if (picked.length >= MAX_SERIES) { msg(`${MAX_SERIES} pays au plus : en retirer un`); return; }
    picked.push(c);
    setQuery({ pays: picked.join(",") });
    drawChips();
    draw();
  });
  typeBox.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const k = b.dataset.t;
    const next = types.includes(k) ? types.filter((x) => x !== k) : [...types, k];
    if (!next.length) return;
    types = next;
    typeBox.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", types.includes(x.dataset.t)));
    setQuery({ types: types.join(",") });
    draw();
  });
  drawChips();

  let end = null, mark = null, stop = null, lastKey = "", last = null;
  function draw() {
    const sp = span(end, win);
    if (!sp) return;
    const { from, to } = sp;
    const key = `${picked}|${types}|${from.toISOString()}|${to.toISOString()}`;
    if (key === lastKey) return;
    lastKey = key;
    load(p.body, () => get("maps/generation", { countries: picked.join(","), types: types.join(","), from: from.toISOString(), to: to.toISOString() }, signal), (r) => {
      last = { r, from, to };
      paintChart();
    }, { signal });
  }
  function paintChart() {
    if (!last) return;
    const { r, from, to } = last;
    stop?.();
    {
      p.note.textContent = `ENTSO-E, ${STEP_NOTE[r.meta.step] ?? STEP_NOTE["publié"]}`;
      const names = Object.keys(r.data.series).sort();
      if (!names.length) { p.body.innerHTML = '<div class="state-msg"><b>Aucune production publiée sur la période.</b></div>'; return; }
      const label = (m) => { const [c, ty] = m.split(" "); return `${c} ${TYPES.find(([k]) => k === ty)?.[1] ?? ty}`; };
      // Couleur = pays (emplacement choisi), trait = filière (plein, tirets, pointillés) : 6 pays x 3 filières.
      const style = (m) => {
        const [c, ty] = m.split(" ");
        const i = picked.indexOf(c);
        return { color: `var(--cat-${(i % 6) + 1})`, dash: MOTIFS[Math.floor(i / 6) * 3 + TYPES.findIndex(([k]) => k === ty)] ?? "" };
      };
      const series = names.map((m) => ({ label: label(m), color: style(m).color, cls: `s1${style(m).dash}`, points: r.data.series[m].map(([a, v]) => [t(a), v]) }));
      p.el.querySelector(".legend")?.remove();
      p.el.append(h(`<div class="legend">${names.map((m, i) => `<span><i class="sw line${style(m).dash}" style="background: ${series[i].color}"></i>${f.esc(series[i].label)}</span>`).join("")}</div>`));
      stop = timeChart(p.body, {
        x0: from.getTime(), x1: to.getTime(), height: 220, series, now: mark, readout: p.readout,
        idle: "Le trait vertical marque l’heure affichée sur la carte ; axe en GW, lecture en MW.", ariaLabel: "Production par pays et filière",
      });
    }
  }
  on(() => stop?.());
  return {
    follow: (state) => { end = Date.parse(`${state.day}T00:00:00Z`); mark = at(state); draw(); },
    mark: (ms) => { if (ms === mark) return; mark = ms; paintChart(); },
  };
}

// --- Éoliennes (Wind turbines charge factors map) ------------------------------------------------------------------

function turbinesTab(slot, signal, on) {
  const p = panel({ title: "Éoliennes et facteur de charge de l’heure", note: "© contributeurs OpenStreetMap, couleur = facteur de charge ERA5 au point, taille = puissance" });
  slot.append(p.el);
  p.el.append(h(`<div class="legend"><span class="heatleg"><span>0 %</span>${rampSteps("wind")}<span>100 %</span></span><span>Heures UTC. Éoliennes sans puissance connue : plus petit point.</span></div>`));
  const u = unitsPanel(slot, signal, on);
  let tb = null, values = null, view = null, bar = null, state = null;
  const grid = new HitGrid(8);
  let lut = null, palette = null;

  const layer = (ctx, vw) => {
    grid.clear();
    if (!tb) return;
    lut ??= colorRamp(token(slot, "--cf-wind-lo"), token(slot, "--cf-wind-hi"), 1);
    palette ??= Array.from({ length: 16 }, (_, k) => { const i = 4 * Math.min(255, k * 17); return `rgb(${lut[i]}, ${lut[i + 1]}, ${lut[i + 2]})`; });
    const west = vw.lon(0), east = vw.lon(vw.w), north = vw.lat(0), south = vw.lat(vw.h);
    const zoom = Math.max(1, 45 / vw.span);
    const paths = Array.from({ length: 16 }, () => new Path2D());
    const { lat, lon, power } = tb;
    const sizes = [0.6, 0.9, 1.3, 1.9].map((s) => Math.min(6, s * Math.sqrt(zoom))); // demi-côtés en px
    for (let i = 0; i < lat.length; i++) {
      const lo = lon[i] / 1e6, la = lat[i] / 1e6;
      if (lo < west || lo > east || la < south || la > north) continue;
      const cf = values ? sample(values, lo, la) : null;
      const k = cf == null ? 0 : Math.min(15, Math.floor(cf * 16));
      const mw = power[i] / 1e6;
      const r = sizes[mw <= 0 ? 0 : mw < 2 ? 1 : mw < 5 ? 2 : 3];
      const x = vw.x(lo), y = vw.y(la);
      paths[k].rect(x - r, y - r, 2 * r, 2 * r);
      if (vw.span < 25) grid.add(x, y, i); // survol seulement à une échelle où les points se distinguent
    }
    paths.forEach((pth, k) => { ctx.fillStyle = palette[k]; ctx.fill(pth); });
  };

  let seq = 0;
  async function paint() {
    const my = ++seq;
    setQuery({ jour: state.day, heure: state.hour });
    try {
      const v = await rasterFrame(state.day, "w", state.hour);
      if (my !== seq) return;
      values = v;
      bar.message("");
    } catch {
      if (my === seq) { values = null; bar.message("raster éolien illisible pour ce jour"); }
    }
    view?.redraw();
    u.mark(at(state));
  }

  load(p.body, async () => {
    const [ts, data] = await Promise.all([timeState(signal), turbines()]);
    return { ...ts, data };
  }, ({ days, state: s, data }) => {
    tb = data;
    state = s;
    p.note.textContent = `© contributeurs OpenStreetMap, ${f.int(tb.lat.length)} éoliennes ; couleur = facteur de charge ERA5 au point, taille = puissance`;
    bar = timeBar(days, state, () => { paint(); u.follow(state); }, on);
    p.el.insertBefore(bar.el, p.readout);
    countries().then((rings) => {
      view = mapView(p.body, {
        bbox: [-12, 35, 32, 66], height: mapH(580), minSpan: 0.2, maxSpan: 360,
        layers: [
          countriesLayer(rings, { fill: () => token(slot, "--color-paper-3"), stroke: () => token(slot, "--color-ink-rule") }),
          layer,
        ],
        hover: (vw, x, y) => {
          const i = grid.nearest(x, y, 8);
          if (i < 0) return vw.span >= 25 ? "Zoomer pour lire une éolienne." : null;
          const lo = tb.lon[i] / 1e6, la = tb.lat[i] / 1e6, mw = tb.power[i] / 1e6;
          const cf = values ? sample(values, lo, la) : null;
          return `Éolienne ${f.dec1(la)}° N ${f.dec1(lo)}° E puissance <b>${mw > 0 ? `${f.dec1(mw)} MW` : "inconnue"}</b> facteur de charge <b>${cfText(cf)}</b>${mw > 0 && cf != null ? ` production estimée <b>${f.dec1(mw * cf)} MW</b>` : ""}`;
        },
        readout: p.readout, idle: "Survoler une éolienne (en zoomant) pour lire sa puissance et son facteur de charge.",
        ariaLabel: "Carte des éoliennes colorées par facteur de charge",
      });
      on(() => view.destroy());
      paint();
    });
    u.follow(state);
  }, { signal });
}

// Série « Generation per unit » : unités ENTSO-E (A73) choisies, avec min, max et moyenne.
function unitsPanel(slot, signal, on) {
  const q = query();
  let country = COUNTRIES.includes(q.upays) ? q.upays : "FR";
  let utype = ["wind_offshore", "wind_onshore", "both"].includes(q.utype) ? q.utype : "both";
  let picked = (q.unites ?? "17W0000014455651").split(",").filter((x) => /^[0-9A-Z-]{16}$/.test(x)).slice(0, MAX_SERIES);
  let win = WINDOWS.some(([k]) => k === q.ufenetre) ? q.ufenetre : "7j";
  let list = [];
  const p = panel({ title: "Production par unité", note: "ENTSO-E, unités de 100 MW et plus, MW" });
  const tools = h('<div class="ctools"></div>');
  const csel = h(`<select class="ctl-select" aria-label="Pays des unités">${COUNTRIES.map((c) => `<option${c === country ? " selected" : ""}>${c}</option>`).join("")}</select>`);
  const usel = h('<select class="ctl-select usel" aria-label="Ajouter une unité"><option value="">ajouter une unité</option></select>');
  tools.append(csel, choice("Type d’éolien", [["both", "tous"], ["wind_onshore", "terrestre"], ["wind_offshore", "en mer"]], utype, (v) => { utype = v; setQuery({ utype: v === "both" ? null : v }); fillUnits(); }), usel,
    choice("Fenêtre", WINDOWS.map(([k, l]) => [k, l]), win, (v) => { win = v; setQuery({ ufenetre: v === "7j" ? null : v }); lastKey = ""; draw(); }));
  p.tools.append(tools);
  const chips = h('<div class="chips uchips"></div>');
  p.el.insertBefore(chips, p.readout);
  const stats = h('<div class="tbl-wrap"></div>');
  p.el.append(stats);
  slot.append(p.el);

  const names = new Map();
  const drawChips = () => {
    chips.innerHTML = picked.map((e, k) => `<button type="button" class="chip" data-e="${f.esc(e)}" aria-label="Retirer ${f.esc(names.get(e) ?? e)}"><i class="sw line${MOTIFS[Math.floor(k / 6)]}" style="background: var(--cat-${(k % 6) + 1})"></i>${f.esc(names.get(e) ?? e)} ×</button>`).join("") || '<span class="note">aucune unité choisie</span>';
  };
  chips.addEventListener("click", (e) => {
    const x = e.target.closest("button")?.dataset.e;
    if (!x) return;
    picked = picked.filter((y) => y !== x);
    setQuery({ unites: picked.join(",") || null });
    drawChips();
    lastKey = "";
    draw();
  });
  csel.addEventListener("change", () => { country = csel.value; setQuery({ upays: country === "FR" ? null : country }); fillUnits(); });
  usel.addEventListener("change", () => {
    const e = usel.value;
    usel.value = "";
    if (!e || picked.includes(e)) return;
    if (picked.length >= MAX_SERIES) return;
    picked.push(e);
    setQuery({ unites: picked.join(",") });
    drawChips();
    lastKey = "";
    draw();
  });
  function fillUnits() {
    const types = utype === "both" ? "wind_offshore,wind_onshore" : utype;
    get("maps/units", { countries: country, types }, signal).then((r) => {
      list = r.data;
      for (const x of list) names.set(x.eic, x.name);
      usel.innerHTML = `<option value="">${list.length ? `ajouter une unité (${list.length})` : "aucune unité dans ce pays"}</option>${list.map((x) => `<option value="${f.esc(x.eic)}">${f.esc(x.name)}</option>`).join("")}`;
      drawChips();
    }).catch(() => {});
  }
  fillUnits();
  drawChips();

  let end = null, mark = null, stop = null, lastKey = "", last = null;
  function draw() {
    const sp = span(end, win);
    if (!sp) return;
    if (!picked.length) { stop?.(); last = null; p.body.innerHTML = '<div class="state-msg"><b>Choisir une unité.</b></div>'; stats.innerHTML = ""; return; }
    const { from, to } = sp;
    const key = `${picked}|${from.toISOString()}|${to.toISOString()}`;
    if (key === lastKey) return;
    lastKey = key;
    load(p.body, () => get("maps/unit-generation", { units: picked.join(","), from: from.toISOString(), to: to.toISOString() }, signal), (r) => {
      for (const [e, n] of Object.entries(r.data.names)) if (!names.has(e)) names.set(e, n);
      drawChips();
      last = { r, from, to };
      paintChart();
    }, { signal });
  }
  function paintChart() {
    if (!last) return;
    const { r, from, to } = last;
    stop?.();
    {
      // Séries indexées par EIC : la couleur suit l'emplacement de l'unité dans la sélection.
      const series = picked.filter((e) => r.data.series[e]).map((e) => ({
        label: r.data.names[e] ?? e, color: `var(--cat-${(picked.indexOf(e) % 6) + 1})`, cls: `s1${MOTIFS[Math.floor(picked.indexOf(e) / 6)]}`,
        points: r.data.series[e].map(([a, v]) => [t(a), v]),
      }));
      if (!series.length) { p.body.innerHTML = '<div class="state-msg"><b>Aucune production publiée pour ces unités sur la période.</b></div>'; stats.innerHTML = ""; return; }
      stop = timeChart(p.body, {
        x0: from.getTime(), x1: to.getTime(), height: 220, yFmt: f.int, series, now: mark, readout: p.readout,
        idle: "Le trait vertical marque l’heure affichée sur la carte.", ariaLabel: "Production par unité",
      });
      stats.innerHTML = `<table class="tbl"><thead><tr><th>Unité</th><th class="num">Min MW</th><th class="num">Max MW</th><th class="num">Moyenne MW</th></tr></thead><tbody>${series
        .map((s) => {
          const v = s.points.map((x) => x[1]).filter((x) => x != null);
          const mean = v.reduce((a, b) => a + b, 0) / (v.length || 1);
          return `<tr><td><i class="sw line${s.cls.slice(2)}" style="background: ${s.color}"></i> ${f.esc(s.label)}</td><td class="num">${f.dec1(f.extent(v)[0])}</td><td class="num">${f.dec1(f.extent(v)[1])}</td><td class="num">${f.dec1(mean)}</td></tr>`;
        })
        .join("")}</tbody></table>`;
    }
  }
  on(() => stop?.());
  return {
    follow: (state) => { end = Date.parse(`${state.day}T00:00:00Z`); mark = at(state); draw(); },
    mark: (ms) => { if (ms === mark) return; mark = ms; paintChart(); },
  };
}
