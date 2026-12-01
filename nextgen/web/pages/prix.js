// Prix day-ahead : zones comparées, carte, distribution, carte de chaleur, heures à prix négatif, prix capturés,
// toutes les zones au dernier jour. Couvre les dashboards Grafana « Euro Day Ahead Prices », « Cumulative negative
// spot hours » et « Capture price and rate in day ahead market ».
import { get, t } from "../lib/api.js";
import { svgEl, timeChart, yearColor } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { countriesOf, europe, point } from "../lib/geo.js";
import { heatmap } from "../lib/heatmap.js";
import { choice, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";
import { xyChart } from "../lib/xy.js";

const DAY = 86400000;
const SLOTS = 6;
const DEFAULT = ["FR", "DE_LU", "BE", "ES", "IT-NORTH", "CH"];
const PERIODS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365], ["tout", "depuis 2015", null]];
const WIDE_MAX = 365; // carte, distribution et carte de chaleur : 1 an au plus (prix de toutes les zones)
const BIN = 10; // largeur des classes de l'histogramme, €/MWh (comme Grafana)
const eur = (v) => (v == null ? "–" : f.dec1(v));
// Libellés courts des zones pour l'axe de la carte de chaleur (marge gauche fixe de lib/heatmap.js).
const SHORT = { "IT-NORTH": "ITN", "IT-CNORTH": "ITCN", "IT-CSOUTH": "ITCS", "IT-SOUTH": "ITS", "IT-Sicily": "ITSI",
  "IT-Sardinia": "ITSA", "IT-Calabria": "ITCA", "IT-SACOAC": "ITSC", IE_SEM: "IE", DE_LU: "DE", NO2NSL: "NO2N" };
// Zones à prix réels : au moins la moitié des pas publiés et non nuls (NO2NSL ne publie presque que des zéros).
const realZones = (zones) => Object.keys(zones).filter((c) => zones[c].filter((v) => v).length >= zones[c].length / 2);
// Rampe séquentielle bornée aux 2e et 98e centiles (comme l'échelle fixe -10..160 de Grafana, mais adaptée à la
// période) ; un prix négatif prend la teinte froide, quel que soit son niveau.
function ramp(values) {
  const all = values.filter((v) => v != null).sort((a, b) => a - b);
  const lo = Math.max(0, all[Math.floor(all.length * 0.02)] ?? 0), hi = all[Math.floor(all.length * 0.98)] ?? 1;
  const color = (v) => {
    if (v == null) return "var(--color-paper-3)";
    if (v < 0) return "var(--heat-neg)";
    // Plancher à 15 % : une zone bon marché reste distincte du fond de carte.
    const k = Math.round(15 + Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1))) * 85);
    return `color-mix(in oklch, var(--heat-hi) ${k}%, var(--heat-lo))`;
  };
  const legend = `<span class="heatleg"><span class="negsw"></span><span>&lt; 0</span><span>${f.int(lo)}</span><i style="background: linear-gradient(90deg, var(--heat-lo), var(--heat-hi))"></i><span>${f.int(hi)} €/MWh</span></span>`;
  return { lo, hi, color, legend };
}

// Prix capturés : profils proposés (mêmes listes que Grafana) et couleur de chaque profil.
const PROFILE_GROUPS = [
  ["Filières réalisées", [
    ["nuclear", "nucléaire"], ["solar", "solaire"], ["wind_onshore", "éolien terrestre"], ["wind_offshore", "éolien en mer"],
    ["hydro_run_of_river_and_poundage", "hydraulique fil de l’eau"], ["hydro_water_reservoir", "hydraulique lacs"],
    ["hydro_pumped_storage", "STEP"], ["fossil_gas", "gaz"], ["fossil_hard_coal", "charbon"],
    ["fossil_brown_coal_lignite", "lignite"], ["fossil_coal_derived_gas", "gaz de charbon"], ["fossil_oil", "fioul"],
    ["fossil_oil_shale", "schiste bitumineux"], ["fossil_peat", "tourbe"], ["biomass", "biomasse"], ["waste", "déchets"],
    ["geothermal", "géothermie"], ["marine", "énergies marines"], ["other_renewable", "autres renouvelables"],
  ], "types"],
  ["Références", [["base", "prix base"], ["demand", "consommation"]], "others"],
  ["Prévisions J−1", [["solar", "solaire prévu"], ["wind_onshore", "éolien terrestre prévu"], ["wind_offshore", "éolien en mer prévu"]], "da"],
];
const PROFILE_COLOR = {
  nuclear: "var(--fuel-nucleaire)", solar: "var(--fuel-solaire)", wind_onshore: "var(--fuel-eolien)",
  wind_offshore: "var(--fuel-eolien)", hydro_run_of_river_and_poundage: "var(--fuel-hydraulique)",
  hydro_water_reservoir: "var(--fuel-hydraulique)", hydro_pumped_storage: "var(--fuel-hydraulique)",
  fossil_gas: "var(--fuel-gaz)", fossil_hard_coal: "var(--fuel-charbon)", fossil_brown_coal_lignite: "var(--fuel-charbon)",
  fossil_coal_derived_gas: "var(--fuel-charbon)", fossil_oil_shale: "var(--fuel-charbon)", fossil_peat: "var(--fuel-charbon)",
  fossil_oil: "var(--fuel-autres)", marine: "var(--fuel-autres)", biomass: "var(--fuel-bio)", waste: "var(--fuel-bio)",
  geothermal: "var(--fuel-bio)", other_renewable: "var(--fuel-bio)", base: "var(--color-ink)", demand: "var(--color-muted)",
};
const PROFILE_LABEL = Object.fromEntries(PROFILE_GROUPS.flatMap(([, items, key]) => items.map(([v, l]) => [key === "da" ? `${v} day ahead` : v, l])));
const CAPTURE_PERIODS = [["60j", "60 j", 60], ["1a", "1 an", 365], ["3a", "3 ans", 3 * 365], ["tout", "depuis 2015", null]];
const BUCKETS = [["1 day", "jour"], ["1 week", "semaine"], ["1 month", "mois"], ["1 year", "année"]];

// Début du jour civil (heure du navigateur, Paris en pratique) : les pas de Grafana sont alignés sur le jour.
// Minuit de Paris du jour contenant ms, quel que soit le fuseau du navigateur.
const dayStart = (ms) => new Date(f.parisMidnight(ms));

// Plage libre (?du=&au=) : séries, carte, distribution, heatmap et prix capturé ; les heures négatives restent par année.
export const FREE_RANGE = true;

export async function render(app, { signal }) {
  document.title = "Prix day-ahead, energy";
  const q = query();
  // La couleur suit l'emplacement : changer une zone ne repeint pas les autres.
  const slots = (q.zones ? q.zones.split(",") : DEFAULT).concat(Array(SLOTS).fill("")).slice(0, SLOTS);
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "7j";
  let negMode = q.neg === "zones" ? "zones" : "annees";
  let negYear = +q.annee || +f.parisDay().slice(0, 4);
  let negCnt = q.nul === "1" ? "inf_eq_0" : "inf_0";
  const cap = {
    types: new Set((q.cap_types ?? "nuclear,solar,wind_onshore,hydro_pumped_storage").split(",").filter(Boolean)),
    others: new Set((q.cap_ref ?? "base").split(",").filter(Boolean)),
    da: new Set((q.cap_da ?? "").split(",").filter(Boolean)),
    bucket: BUCKETS.some(([b]) => b === q.cap_pas) ? q.cap_pas : "1 week",
    period: CAPTURE_PERIODS.find((p) => p[0] === q.cap_periode) ? q.cap_periode : "60j",
  };

  const head = h('<div class="title"><h1>Prix</h1><p>Prix day-ahead du couplage européen, EUR/MWh, heure de Paris.</p></div>');
  const kpiSlot = h("<div></div>");
  const pr = panel({ title: "Prix day-ahead", note: "" });
  const picker = h(`<div class="zpick">${slots
    .map((_, k) => `<label class="zslot"><i class="sw" style="background: var(--cat-${k + 1})"></i><select class="ctl-select" data-k="${k}" aria-label="Zone ${k + 1}"></select></label>`)
    .join("")}</div>`);
  pr.tools.append(choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); drawPrices(); drawWide(); }));
  pr.el.insertBefore(picker, pr.readout);

  const map = panel({ title: "Carte des prix", note: "" });
  const dist = panel({ title: "Distribution des prix", note: "" });
  const heat = panel({ title: "Prix par zone et par pas", note: "" });
  const neg = panel({ title: "Heures à prix négatif, cumul depuis le 1er janvier", note: "" });
  const capP = panel({ title: "Prix capturé", note: "" });
  const capR = panel({ title: "Taux de capture", note: "prix capturé rapporté au prix base de la zone" });
  const all = panel({ title: "Toutes les zones", note: "", readout: false });

  // Réglages des heures négatives : mode, année, seuil.
  const negTools = h('<div class="ptools"></div>');
  const yearSel = h(`<select class="ctl-select" aria-label="Année">${Array.from({ length: +f.parisDay().slice(0, 4) - 2014 }, (_, i) => 2015 + i)
    .reverse().map((y) => `<option${y === negYear ? " selected" : ""}>${y}</option>`).join("")}</select>`);
  negTools.append(
    choice("Séries", [["annees", "1re zone, toutes années"], ["zones", "zones choisies, une année"]], negMode, (v) => { negMode = v; setQuery({ neg: v === "zones" ? v : null }); syncNeg(); drawNeg(); }),
    yearSel,
    choice("Seuil", [["inf_0", "< 0"], ["inf_eq_0", "≤ 0"]], negCnt, (v) => { negCnt = v; setQuery({ nul: v === "inf_eq_0" ? "1" : null }); drawNeg(); }),
  );
  const syncNeg = () => { yearSel.hidden = negMode !== "zones"; };
  syncNeg();
  yearSel.addEventListener("change", () => { negYear = +yearSel.value; setQuery({ annee: negYear }); drawNeg(); });
  neg.tools.append(negTools);

  // Réglages des prix capturés : profils (cases à cocher groupées), pas, période.
  const profBox = h(`<details class="profiles"><summary>Profils</summary><div class="pgroups">${PROFILE_GROUPS.map(([title, items, key]) => `<fieldset><legend>${f.esc(title)}</legend>${items
    .map(([v, l]) => `<label><input type="checkbox" data-k="${key}" value="${v}"${cap[key].has(v) ? " checked" : ""}> ${f.esc(l)}</label>`).join("")}</fieldset>`).join("")}</div></details>`);
  profBox.addEventListener("change", (e) => {
    const box = e.target;
    cap[box.dataset.k][box.checked ? "add" : "delete"](box.value);
    setQuery({ cap_types: [...cap.types].join(","), cap_ref: [...cap.others].join(","), cap_da: [...cap.da].join(",") || null });
    drawCapture();
  });
  const capTools = h('<div class="ptools"></div>');
  capTools.append(
    choice("Pas", BUCKETS, cap.bucket, (v) => { cap.bucket = v; setQuery({ cap_pas: v }); drawCapture(); }),
    choice("Période", CAPTURE_PERIODS.map(([v, l]) => [v, l]), cap.period, (v) => { cap.period = v; setQuery({ cap_periode: v }); drawCapture(); }),
  );
  capP.tools.append(capTools);
  capP.el.insertBefore(profBox, capP.readout);

  const grid = h('<div class="grid one"></div>');
  const pair = h('<div class="grid even"></div>');
  pair.append(map.el, dist.el);
  grid.append(pr.el, pair, heat.el, neg.el, capP.el, capR.el, all.el);
  app.append(head, kpiSlot, grid);

  get("prices/zones", {}, signal).then((r) => {
    const opts = r.data.map((z) => z.code);
    picker.querySelectorAll("select").forEach((sel) => {
      const k = +sel.dataset.k;
      sel.innerHTML = `<option value="">aucune</option>${opts.map((c) => `<option${c === slots[k] ? " selected" : ""}>${f.esc(c)}</option>`).join("")}`;
    });
  });
  picker.addEventListener("change", (e) => {
    const k = +e.target.dataset.k;
    slots[k] = e.target.value;
    setQuery({ zones: slots.join(",").replace(/,+$/, "") });
    drawPrices();
    if (wideData) { renderDist(); renderMap(); }
    drawNeg();
    drawCapture();
    if (k === 0) drawAll();
  });
  const chosen = () => slots.map((z, k) => [z, k]).filter(([z]) => z);

  let stopPrices = null;
  function drawPrices() {
    stopPrices?.();
    const zs = chosen();
    if (!zs.length) { pr.body.innerHTML = '<div class="state-msg"><b>Aucune zone choisie.</b></div>'; return; }
    const days = PERIODS.find((p) => p[0] === period)[2];
    const fr = freeRange();
    const to = fr?.to ?? new Date(Date.now() + 2 * DAY);
    const from = fr?.from ?? (days ? new Date(Date.now() - days * DAY) : new Date("2015-01-01T00:00:00+01:00"));
    load(pr.body, () => get("prices/day-ahead", { zones: zs.map(([z]) => z).join(","), from: from.toISOString(), to: to.toISOString() }, signal), (r) => {
      const { step, zones } = r.data;
      pr.note.textContent = step === "day" ? "moyennes journalières" : "pas publié (15 min depuis octobre 2025)";
      const series = zs.map(([z, k]) => ({
        label: z, color: `var(--cat-${k + 1})`, cls: "s1", step: step !== "day", tail: false, fmt: eur,
        points: zones[z].map(([a, v]) => [t(a), v]),
      }));
      const pts = series.flatMap((s) => s.points);
      if (!pts.length) { pr.body.innerHTML = '<div class="state-msg"><b>Aucun prix publié sur la période.</b></div>'; return; }
      const vals = pts.map((p) => p[1]).filter((v) => v != null);
      const [lo, hi] = f.extent(vals, 0);
      const [x0, xLast] = f.extent(pts.map((p) => p[0]));
      const x1 = xLast + (step === "day" ? DAY : 15 * 60000);
      stopPrices = timeChart(pr.body, {
        x0, x1, yMin: lo < 0 ? lo * 1.05 : 0, yMax: hi * 1.05, height: 280, yFmt: f.int, series, panel: pr,
        refs: lo < 0 ? [{ v: 0 }] : [], now: Date.now(), readout: pr.readout,
        tFmt: step === "day" ? f.date : f.dateTime,
        idle: "Survoler pour lire les prix de chaque zone ; le trait vertical marque l’heure actuelle, au-delà les prix de demain.",
        ariaLabel: "Prix day-ahead par zone",
      });
    });
  }

  // Prix de toutes les zones sur la période (au plus 1 an) : carte, distribution, carte de chaleur.
  let wideData = null, wideNote = "";
  function drawWide() {
    wideData = null;
    mapIdx = null;
    const days = Math.min(PERIODS.find((p) => p[0] === period)[2] ?? Infinity, WIDE_MAX);
    const capped = days < (PERIODS.find((p) => p[0] === period)[2] ?? Infinity);
    const fr = freeRange();
    const to = fr?.to ?? dayStart(Date.now() + 2 * DAY);
    const from = fr?.from ?? dayStart(to - days * DAY);
    const req = get("prices/wide", { from: from.toISOString(), to: to.toISOString() }, signal);
    const step = days > 62 ? "pas horaire" : "pas publié";
    wideNote = `${step}${capped ? ", limité à la dernière année" : ""}`;
    for (const p of [map, dist, heat]) p.note.textContent = wideNote;
    let first = true;
    const onData = (r) => {
      if (!first) return;
      first = false;
      wideData = { times: r.data.times.map(t), zones: r.data.zones };
      renderMap();
      renderDist();
      renderHeat();
    };
    load(map.body, () => req, onData);
    load(dist.body, () => req, () => {});
    load(heat.body, () => req, () => {});
  }

  // Durée (heures) de chaque pas : écart au pas suivant (le dernier reprend le précédent).
  const stepHours = (times) => times.map((x, i) => ((times[i + 1] ?? x + (x - (times[i - 1] ?? x - 3600000))) - x) / 3600000);

  let stopDist = null;
  function renderDist() {
    stopDist?.();
    const zs = chosen().filter(([z]) => wideData.zones[z]);
    if (!zs.length) { dist.body.innerHTML = '<div class="state-msg"><b>Aucune zone choisie avec des prix sur la période.</b></div>'; return; }
    const hrs = stepHours(wideData.times);
    const vals = zs.flatMap(([z]) => wideData.zones[z].filter((v) => v != null));
    const [vLo, vHi] = f.extent(vals);
    const lo = Math.floor(vLo / BIN) * BIN, hi = Math.ceil(vHi / BIN) * BIN + BIN;
    const n = Math.round((hi - lo) / BIN);
    const series = zs.map(([z, k]) => {
      const cnt = new Array(n).fill(0);
      wideData.zones[z].forEach((v, i) => { if (v != null) cnt[Math.min(n - 1, Math.floor((v - lo) / BIN))] += hrs[i]; });
      // Contour en escalier : chaque classe est un palier de BIN €/MWh.
      const points = [[lo, 0]];
      cnt.forEach((c, i) => { points.push([lo + i * BIN, c], [lo + (i + 1) * BIN, c]); });
      points.push([hi, 0]);
      return { label: z, color: `var(--cat-${k + 1})`, points, fmt: (v) => `${f.dec1(v)} h` };
    });
    stopDist = xyChart(dist.body, {
      series, xMin: lo, xMax: hi, yMin: 0, height: 260, xFmt: (v) => f.int(v), yFmt: f.int,
      xTitle: "€/MWh", yTitle: "heures", readout: dist.readout, refs: lo < 0 ? [{ x: 0 }] : [],
      idle: `Heures passées dans chaque classe de ${BIN} €/MWh, zones choisies.`,
      ariaLabel: "Distribution des prix day-ahead",
    });
  }

  let stopHeat = null;
  function renderHeat() {
    stopHeat?.();
    const { times, zones } = wideData;
    const codes = realZones(zones).sort((a, b) => a.localeCompare(b));
    // Au plus 400 colonnes : pas regroupés par moyenne au-delà.
    const g = Math.max(1, Math.ceil(times.length / 400));
    const cols = [], values = [];
    for (let i = 0; i < times.length; i += g) {
      cols.push({ t: times[i] });
      values.push(codes.map((c) => {
        const vs = zones[c].slice(i, i + g).filter((v) => v != null);
        return vs.length ? vs.reduce((s, v) => s + v, 0) / vs.length : null;
      }));
    }
    const { lo, hi, legend } = ramp(values.flat());
    const span = times.at(-1) - times[0];
    // Libellé court (9 caractères) : les graduations de lib/heatmap.js sont espacées d'environ 70 px.
    const colFmt = (c) => (span > 8 * DAY ? f.day(c.t) : `${f.day(c.t)} ${f.hm(c.t).slice(0, 2)}h`);
    const idle = `Une ligne par zone ; teinte bornée aux 2e et 98e centiles, prix négatifs au plus sombre. ${legend}`;
    stopHeat = heatmap(heat.body, {
      cols, rows: codes, values, min: lo, max: hi, height: Math.max(240, codes.length * 11 + 24),
      fmt: (v) => `${eur(v)} €/MWh`, colFmt, rowFmt: (c) => SHORT[c] ?? c, readout: heat.readout, idle,
      ariaLabel: "Carte de chaleur des prix day-ahead par zone",
    });
  }

  // Carte : zones colorées par leur prix au pas choisi ; curseur temporel et lecture en boucle.
  let mapIdx = null, playing = null;
  signal?.addEventListener("abort", () => clearInterval(playing)); // une fois : la lecture s'arrête avec la page
  async function renderMap() {
    // Un rendu remplace le précédent : la lecture en cours s'arrête.
    clearInterval(playing);
    playing = null;
    const base = await europe();
    const { times, zones } = wideData;
    if (!times.length) { map.body.innerHTML = '<div class="state-msg"><b>Aucun prix sur la période.</b></div>'; return; }
    const now = Date.now();
    if (mapIdx == null || mapIdx >= times.length) {
      const k = times.findLastIndex((x) => x <= now);
      mapIdx = k < 0 ? times.length - 1 : k;
    }
    const codes = realZones(zones);
    const { color, legend } = ramp(codes.flatMap((c) => zones[c]));
    const svg = svgEl("svg", { viewBox: `60 130 760 677`, class: "emap", role: "img", "aria-label": "Carte des prix day-ahead par zone" });
    const byCountry = {};
    for (const c of codes) for (const a of countriesOf(c) ?? []) byCountry[a] = c;
    for (const [a, d] of Object.entries(base.countries)) {
      const z = byCountry[a];
      svg.append(svgEl("path", { d, class: z ? "cz" : "cbg", "data-z": z ?? null }));
    }
    const discs = codes.filter((c) => !countriesOf(c) && point(c));
    for (const c of discs) {
      const [x, y] = point(c);
      svg.append(svgEl("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 11, class: "zd", "data-z": c }));
    }
    const labels = svgEl("g", { class: "zl" });
    for (const c of codes) {
      const p = point(c);
      if (!p) continue;
      const tx = svgEl("text", { x: p[0].toFixed(1), y: (p[1] + 3.5).toFixed(1), "data-z": c });
      labels.append(tx);
    }
    svg.append(labels);
    const range = h(`<input type="range" class="trange" min="0" max="${times.length - 1}" value="${mapIdx}" aria-label="Pas affiché">`);
    const play = h('<button type="button" class="btn">Lecture</button>');
    const when = h('<span class="when"></span>');
    const ctl = h('<div class="mapctl"></div>');
    ctl.append(play, range, when);
    const paint = () => {
      const i = mapIdx;
      when.textContent = f.dateTime(times[i]);
      range.value = i;
      svg.querySelectorAll("[data-z]").forEach((el) => {
        const v = zones[el.dataset.z]?.[i];
        if (el.tagName === "text") el.textContent = v == null ? "" : f.int(v);
        else el.style.fill = color(v);
      });
    };
    range.addEventListener("input", () => { mapIdx = +range.value; paint(); });
    play.addEventListener("click", () => {
      if (playing) { clearInterval(playing); playing = null; play.textContent = "Lecture"; return; }
      play.textContent = "Pause";
      playing = setInterval(() => { mapIdx = (mapIdx + 1) % times.length; paint(); }, 250);
    });
    svg.addEventListener("pointermove", (e) => {
      const z = e.target.dataset?.z;
      map.readout.innerHTML = z ? `<b>${f.esc(z)}</b> ${eur(zones[z]?.[mapIdx])} €/MWh, ${f.dateTime(times[mapIdx])}` : "&nbsp;";
    });
    svg.addEventListener("pointerleave", () => { map.readout.innerHTML = `Prix au pas choisi. ${legend}`; });
    map.readout.innerHTML = `Prix au pas choisi. ${legend}`;
    map.body.replaceChildren(svg, ctl);
    paint();
  }

  let stopNeg = null;
  function drawNeg() {
    stopNeg?.();
    const zs = negMode === "zones" ? chosen() : [[slots[0] || "FR", 0]];
    if (!zs.length) { neg.body.innerHTML = '<div class="state-msg"><b>Aucune zone choisie.</b></div>'; return; }
    const params = { zones: zs.map(([z]) => z).join(","), cnt: negCnt };
    if (negMode === "zones") params.years = negYear;
    load(neg.body, () => get("prices/negative", params, signal), (r) => {
      const ser = r.data.series.filter((s) => s.points.length);
      neg.note.textContent = `${negMode === "zones" ? negYear : zs[0][0]}, prix ${negCnt === "inf_0" ? "strictement négatif" : "négatif ou nul"}`;
      const base = Date.parse(`${+f.parisDay().slice(0, 4)}-01-01T00:00:00+01:00`);
      const n = ser.length;
      const slotOf = Object.fromEntries(zs.map(([z, k]) => [z, k]));
      const series = ser.map((s, i) => ({
        label: negMode === "zones" ? s.zone : String(s.year),
        color: negMode === "zones" ? `var(--cat-${slotOf[s.zone] + 1})` : yearColor(s.year, ser.at(-1).year),
        cls: negMode === "annees" && i === n - 1 ? "s1 thick" : "s1",
        fmt: (v) => `${f.int(v)} h`,
        points: s.points.map(([doy, v]) => [base + (doy - 1) * DAY, v]),
      }));
      if (!series.length) { neg.body.innerHTML = '<div class="state-msg"><b>Aucun prix publié pour ces réglages.</b></div>'; return; }
      stopNeg = timeChart(neg.body, {
        x0: base, x1: base + 366 * DAY, height: 240, yFmt: f.int, series, panel: neg, delta: negMode === "annees" ? series.at(-1).label : null, readout: neg.readout,
        tFmt: f.day, idle: series.map((s) => `${f.esc(s.label)} <b>${f.int(s.points.at(-1)[1])} h</b>`).join(" "),
        ariaLabel: "Heures à prix négatif cumulées",
      });
    });
  }

  let stopCap = [];
  const ZSTYLE = ["", " zdash", " zdot", " zmix", " zlong", " zsparse"];
  function drawCapture() {
    stopCap.forEach((s) => s?.());
    const zs = chosen().slice(0, ZSTYLE.length); // zone codée par le motif du trait (6 motifs, 6 zones)
    if (!zs.length) { capP.body.innerHTML = capR.body.innerHTML = '<div class="state-msg"><b>Aucune zone choisie.</b></div>'; return; }
    if (!cap.types.size && !cap.others.size && !cap.da.size) {
      capP.body.innerHTML = capR.body.innerHTML = '<div class="state-msg"><b>Aucun profil choisi.</b><span>Cocher au moins une filière, une référence ou une prévision.</span></div>';
      return;
    }
    const days = CAPTURE_PERIODS.find((p) => p[0] === cap.period)[2];
    const fr = freeRange();
    const to = fr?.to ?? dayStart(Date.now());
    const from = fr?.from ?? (days ? dayStart(to - days * DAY) : new Date("2015-01-01T00:00:00+01:00"));
    const req = get("prices/capture", {
      zones: zs.map(([z]) => z).join(","), types: [...cap.types].join(","), others: [...cap.others].join(","),
      da: [...cap.da].join(","), bucket: cap.bucket, from: from.toISOString(), to: to.toISOString(),
    }, signal);
    capP.note.textContent = `${zs.map(([z]) => z).join(", ")} (une zone par motif de trait : plein, tirets, pointillés, mixte, long, espacé), pas : ${BUCKETS.find(([b]) => b === cap.bucket)[1]}`;
    let first = true;
    const onData = (r) => {
      if (!first) return;
      first = false;
      const ser = r.data.series;
      if (!ser.length) { capP.body.innerHTML = capR.body.innerHTML = '<div class="state-msg"><b>Aucune donnée pour ces réglages.</b></div>'; return; }
      const zi = Object.fromEntries(zs.map(([z], i) => [z, i]));
      const mk = (col, fmt) => ser.map((s) => {
        const da = s.profile.endsWith(" day ahead");
        const key = da ? s.profile.replace(" day ahead", "") : s.profile;
        return {
          label: `${s.zone} ${PROFILE_LABEL[s.profile] ?? s.profile}`,
          color: PROFILE_COLOR[key] ?? "var(--color-ink-2)",
          cls: `s1${ZSTYLE[zi[s.zone]]}${da ? " thin" : ""}`,
          step: true, tail: false, fmt,
          points: s.points.map((p) => [t(p[0]), p[col]]),
        };
      });
      const x0 = from.getTime(), x1 = to.getTime();
      const prices = mk(1, (v) => `${eur(v)} €`);
      const rates = mk(2, (v) => `${f.int(v * 100)} %`);
      const pv = prices.flatMap((s) => s.points.map((p) => p[1])).filter((v) => v != null);
      const rv = rates.flatMap((s) => s.points.map((p) => p[1])).filter((v) => v != null);
      const legend = ser.map((s, i) => `<span><i class="sw line${ZSTYLE[zi[s.zone]]}" style="background: ${prices[i].color}"></i>${f.esc(prices[i].label)}</span>`).join("");
      stopCap = [
        timeChart(capP.body, {
          x0, x1, yMin: f.extent(pv, 0)[0], yMax: f.extent(pv, 0)[1] * 1.05, height: 240, yFmt: f.int, series: prices,
          readout: capP.readout, tFmt: f.date, idle: `<span class="caplegend">${legend}</span>`, ariaLabel: "Prix capturé par profil",
        }),
        timeChart(capR.body, {
          x0, x1, yMin: Math.min(0, ...rv), yMax: Math.max(1.1, ...rv) * 1.02, height: 200, yFmt: (v) => `${f.int(v * 100)} %`,
          series: rates, refs: [{ v: 1 }], readout: capR.readout, tFmt: f.date,
          idle: "Au-dessus de 100 %, le profil produit quand le prix est au-dessus de la moyenne.", ariaLabel: "Taux de capture par profil",
        }),
      ];
    };
    load(capP.body, () => req, onData);
    load(capR.body, () => req, () => {});
  }

  function drawAll() {
    load(all.body, () => get("prices/overview", {}, signal), (r) => {
      // Zones sans prix réel (NO2NSL publie des zéros) écartées.
      const rows = r.data.filter((x) => x.min !== 0 || x.max !== 0).sort((a, b) => b.avg - a.avg);
      const lo = f.extent(rows.map((x) => x.min), 0)[0], hi = f.extent(rows.map((x) => x.max))[1];
      const sx = (v) => (100 * (v - lo)) / (hi - lo || 1);
      const day = rows.map((x) => x.day).sort().at(-1);
      all.note.textContent = `dernier jour publié par zone, le plus souvent le ${f.date(t(day))}`;
      const ref = rows.find((x) => x.zone === (slots[0] || "FR"));
      if (ref) {
        kpiSlot.replaceChildren(kpis([
          { label: `Prix moyen ${ref.zone}`, value: eur(ref.avg), unit: "€/MWh", sub: `livraison le ${f.date(t(ref.day))}` },
          { label: "Plage du jour", value: `${f.int(ref.min)} à ${f.int(ref.max)}`, unit: "€/MWh", sub: "min et max au pas publié" },
          { label: "Moyenne 30 jours", value: eur(ref.avg_30d), unit: "€/MWh", sub: "prix base" },
          { label: "Heures négatives", value: f.int(ref.neg_ytd), unit: "h", sub: `depuis le 1er janvier ; ${f.int(ref.neg_prev)} h à la même date l’an dernier`, hot: ref.neg_ytd > ref.neg_prev },
        ]));
      }
      all.body.innerHTML = `<div class="tbl-wrap"><table class="tbl ptbl"><thead><tr><th>Zone</th><th class="num">Moyenne</th><th class="rng">Min, moyenne, max <span>${f.int(lo)} à ${f.int(hi)} €/MWh</span></th><th class="num">Min</th><th class="num">Max</th><th class="num">H. nég. jour</th><th class="num">H. nég. année</th><th class="num">à date n−1</th><th class="num">Jour</th></tr></thead><tbody>${rows
        .map((x) => `<tr${slots.includes(x.zone) ? ' class="sel"' : ""}><td>${f.esc(x.zone)}</td><td class="num">${eur(x.avg)}</td>
          <td class="rng"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">${lo < 0 ? `<line class="z" x1="${sx(0)}" x2="${sx(0)}" y1="0" y2="10"/>` : ""}<line class="r" x1="${sx(x.min)}" x2="${sx(x.max)}" y1="5" y2="5"/><line class="m" x1="${sx(x.avg)}" x2="${sx(x.avg)}" y1="1" y2="9"/></svg></td>
          <td class="num">${f.int(x.min)}</td><td class="num">${f.int(x.max)}</td><td class="num">${x.neg_hours ? f.dec1(x.neg_hours) : "–"}</td>
          <td class="num">${f.int(x.neg_ytd)}</td><td class="num">${f.int(x.neg_prev)}</td><td class="num">${f.day(t(x.day))}</td></tr>`)
        .join("")}</tbody></table></div>`;
    });
  }

  drawPrices();
  drawWide();
  drawNeg();
  drawCapture();
  drawAll();
}
