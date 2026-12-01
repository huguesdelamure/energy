// Éolien en mer : production horaire par parc, parc empilé dans le temps, facteur de charge mensuel, cumul annuel,
// indisponibilités REMIT.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { heatLegend, heatmap } from "../lib/heatmap.js";
import { drawWall, renderOutages, siteName, stopper } from "../lib/sitewall.js";
import { choice, empty, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const HOUR = 3600000;

// Plage libre (?du=&au=) : seul le panneau « Production du parc » la suit.
export const FREE_RANGE = true;

// Nom RTE -> nom usuel du parc, couleur fixe.
const PARKS = {
  "BANC DE GUERANDE": ["Saint-Nazaire", "--cat-1"],
  FECAMP: ["Fécamp", "--cat-3"],
  "PARC EOLIEN EN MER DE LA BAIE DE ST-BRIEUC": ["Saint-Brieuc", "--cat-4"],
  "FERME EOLIENNE DE VENT-DES-ILES": ["Yeu et Noirmoutier", "--cat-5"],
  "FERME EOLIENNE DE RIDENS-DE-DIEPPE": ["Dieppe et Le Tréport", "--cat-6"],
};
const parkName = (s) => PARKS[s]?.[0] ?? siteName(String(s ?? "").replace(/^(FERME EOLIENNE|PARC EOLIEN EN MER) DE (LA )?/i, ""));
const parkColor = (s) => PARKS[s]?.[1] ?? "--cat-2";
const GROUPS = [["eolien", "éolien en mer", "--fuel-eolien", ["eolien_mer"]]];

export async function render(app, { signal }) {
  document.title = "Éolien en mer, energy";
  const stops = [];
  const head = h('<div class="title"><h1>Éolien en mer</h1><p>Les parcs français en service, heure par heure.</p></div>');
  const kpiSlot = h('<div class="kpis" aria-busy="true"><div class="kpi"><small>&nbsp;</small><span class="v skel" style="width:8ch">&nbsp;</span><span class="s">&nbsp;</span></div></div>');
  const wallP = panel({
    title: "Parcs",
    note: "MW, production horaire publiée par RTE, échelle de 0 à la capacité du parc",
    legend: '<span><i class="sw line"></i>Production horaire</span><span><i class="sw off"></i>Groupes indisponibles en ce moment (REMIT)</span><span>Capacité : RTE, sinon registre ODRÉ</span>',
  });
  const fleetP = panel({ title: "Production du parc", note: "" });
  const cfP = panel({ title: "Facteur de charge mensuel", note: "énergie produite / capacité actuelle × heures publiées ; faible tant qu’un parc se construit" });
  const yearP = panel({ title: "Cumul annuel", note: "" });
  const outP = panel({ title: "Indisponibilités", note: "", readout: false });
  const row = (cls, ...els) => { const g = h(`<div class="grid ${cls}"></div>`); g.append(...els.map((p) => p.el)); return g; };
  app.append(head, kpiSlot, row("one", wallP), row("one", fleetP), row("even", cfP, yearP), row("one", outP));

  // Une seule requête par jeu tant qu'elle réussit ; un échec est oublié, pour que « Réessayer » relance vraiment.
  const shared = (endpoint, params = {}) => {
    let p = null;
    return () => (p ??= get(endpoint, params, signal).catch((e) => { p = null; throw e; }));
  };
  const plantsBy = {};
  const plants = (hours) => (plantsBy[hours] ??= shared("offshore/plants", { hours }))();
  const history = shared("offshore/history");
  const outages = shared("offshore/outages");
  const hours = ["24", "72", "168"].includes(query().mur) ? query().mur : "72";
  renderKpis(kpiSlot, () => plants(hours), history, outages, signal);
  renderParks(wallP, plants, hours, signal);
  renderFleet(fleetP, signal, stopper(stops));
  renderCf(cfP, history, signal, stopper(stops));
  renderYearly(yearP, history, signal, stopper(stops));
  renderOutages(outP, outages, signal);
  return () => stops.forEach((s) => s());
}

function renderKpis(slot, plants, history, outages, signal) {
  Promise.allSettled([plants(), history(), outages()]).then(([p, y, o]) => {
    if (signal.aborted) return;
    const items = [];
    if (p.status === "fulfilled") {
      const sites = (p.value.data ?? []).filter((s) => s.published);
      const last = p.value.meta.last;
      const fresh = document.getElementById("fresh");
      if (fresh) fresh.innerHTML = last ? `RTE <b>${f.dateTime(last)}</b>` : "";
      const gen = (l) => l.reduce((a, s) => a + Math.max(0, s.last ?? 0), 0);
      const known = sites.filter((s) => s.capacity > 0);
      const cap = known.reduce((a, s) => a + s.capacity, 0);
      items.push(
        { label: `Production ${last ? f.hm(last) : ""}`, value: f.int(gen(sites)), unit: "MW", sub: `${sites.length} parcs` },
        { label: "Facteur de charge", value: cap ? f.int((100 * gen(known)) / cap) : "–", unit: "%", sub: `${f.int(cap)} MW de capacité connue, ${known.length} parcs` },
      );
    } else ["Production", "Facteur de charge"].forEach((l) => items.push({ label: l, value: "–", sub: "données indisponibles" }));
    if (y.status === "fulfilled") {
      const ys = y.value.data.years ?? {};
      const cur = Object.keys(ys).sort().at(-1);
      if (cur) {
        const [doy, v] = ys[cur].at(-1);
        const prev = ys[String(+cur - 1)]?.find((x) => x[0] === doy)?.[1];
        items.push({ label: `Énergie ${cur}`, value: f.dec1(v / 1000), unit: "TWh", sub: prev != null ? `${f.dec1(prev / 1000)} TWh à la même date en ${+cur - 1}` : "depuis le 1er janvier" });
      }
    } else items.push({ label: "Énergie annuelle", value: "–", sub: "données indisponibles" });
    if (o.status === "fulfilled") {
      const on = (o.value.data ?? []).filter((m) => m.ongoing);
      items.push({ label: "Indisponibilités en cours", value: f.int(on.length), unit: on.length > 1 ? "messages" : "message", sub: "REMIT", hot: on.length > 0 });
    } else items.push({ label: "Indisponibilités en cours", value: "–", sub: "données indisponibles" });
    slot.replaceWith(kpis(items));
  });
}

function renderParks(p, plants, initial, signal) {
  let hours = initial;
  const tools = h('<div class="tools"></div>');
  tools.append(choice("Fenêtre", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ mur: v === "72" ? null : v }); draw(); }));
  p.tools.append(tools);
  const draw = () => load(p.body, () => plants(hours), (res) => {
    const all = res.data ?? [];
    const sites = all.filter((s) => s.published);
    if (!sites.length || !res.meta.from || !res.meta.last) return empty(p.body, "Aucune production publiée sur la fenêtre.");
    drawWall(p, sites, res.meta, { groups: GROUPS, hidden: all.filter((s) => !s.published), name: parkName, tag: false });
  }, { signal, rows: 4 });
  draw();
}

const PERIODS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365]];

function renderFleet(p, signal, st) {
  let period = PERIODS.some(([k]) => k === query().parc) ? query().parc : "31j";
  const fr = freeRange();
  if (!fr) p.tools.append(choice("Période", PERIODS.map(([k, l]) => [k, l]), period, (v) => { period = v; setQuery({ parc: v === "31j" ? null : v }); draw(); }));
  const draw = () => {
    st.reset();
    p.el.querySelector(".legend")?.remove();
    // Fin arrondie à l'heure suivante : URL stable d'un affichage à l'autre, donc servie par le cache de l'API.
    const now = Math.ceil(Date.now() / HOUR) * HOUR;
    const from = fr ? fr.from : new Date(now - PERIODS.find(([k]) => k === period)[2] * DAY);
    const to = fr ? fr.to : new Date(now);
    if (fr && fr.to - fr.from > 400 * DAY) return empty(p.body, "Période trop longue pour ce panneau.", "400 jours au plus : raccourcir la période libre.");
    load(p.body, () => get("offshore/production", { from: from.toISOString(), to: to.toISOString() }, signal), (res) => {
      const times = (res.data.times ?? []).map(t);
      const keys = Object.keys(res.data.series ?? {}).sort((a, b) => Object.keys(PARKS).indexOf(a) - Object.keys(PARKS).indexOf(b));
      if (!times.length) return empty(p.body, "Aucune production publiée sur la période.");
      const hourly = res.meta.step !== "day";
      const mw = (v) => `${f.int(v)} MW`;
      p.note.textContent = `MW, ${fr ? `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}` : `${PERIODS.find(([k]) => k === period)[1]} glissants`}, ${hourly ? "pas horaire" : "moyennes journalières"}`;
      // Empilement : une valeur absente ou négative (auxiliaires) compte pour 0 dans la hauteur, la lecture garde la vraie.
      let base = new Array(times.length).fill(0);
      const tops = keys.map((k) => (base = base.map((b, i) => b + Math.max(0, res.data.series[k][i] ?? 0))));
      const total = times.map((_, i) => keys.reduce((a, k) => a + (res.data.series[k][i] ?? 0), 0));
      const layers = keys.map((k, j) => ({
        label: parkName(k), cls: "layer", color: `var(${parkColor(k)})`, fill: `color-mix(in oklch, var(${parkColor(k)}) 80%, var(--color-paper-2))`,
        points: times.map((x, i) => [x, tops[j][i]]), own: res.data.series[k], fmt: mw,
      })).reverse();
      const totalS = { label: "total", cls: "s1", color: "var(--color-ink)", points: times.map((x, i) => [x, tops.at(-1)[i]]), own: total, fmt: mw };
      p.el.append(h(`<div class="legend">${keys.map((k) => `<span><i class="sw" style="--c: color-mix(in oklch, var(${parkColor(k)}) 80%, var(--color-paper-2))"></i>${f.esc(parkName(k))}</span>`).join("")}<span><i class="sw ln" style="--c: var(--color-ink)"></i>total</span></div>`));
      p.body.innerHTML = '<div class="pb chart"></div>';
      const tFmt = hourly ? f.dateTime : f.date;
      const li = times.length - 1;
      st.add(timeChart(p.body.firstChild, {
        x0: times[0], x1: times[li] + (hourly ? HOUR : DAY), yMax: Math.max(1, f.extent(tops.at(-1), 0, 0)[1]) * 1.05, height: 260, yFmt: f.int,
        series: [...layers, totalS], readout: p.readout, tFmt,
        idle: `Dernier pas <b>${tFmt(times[li])}</b> total <b>${mw(total[li])}</b>`, ariaLabel: "Production éolienne en mer empilée par parc",
      }));
    }, { signal });
  };
  draw();
}

function renderCf(p, history, signal, st) {
  load(p.body, history, (r) => {
    st.reset();
    const ms = r.data.months ?? {};
    const keys = Object.keys(ms).sort((a, b) => Object.keys(PARKS).indexOf(a) - Object.keys(PARKS).indexOf(b));
    const first = keys.flatMap((k) => Object.keys(ms[k])).sort()[0];
    if (!first) return empty(p.body, "Aucune production publiée.");
    const cols = [];
    const end = f.parisDay().slice(0, 7);
    for (let [y, m] = first.split("-").map(Number), c = first; c < end; m === 12 ? (y++, (m = 1)) : m++, c = `${y}-${String(m).padStart(2, "0")}`) cols.push({ t: f.parisMidnight(`${c}-01`), key: c });
    const values = cols.map((c) => keys.map((k) => ms[k][c.key]?.[1] ?? null));
    if (!cols.length) return empty(p.body, "Aucun mois complet publié.");
    const max = Math.max(0.1, f.extent(values.flat().filter((v) => v != null), 0, 0)[1]);
    const pct = (v) => `${f.int(v * 100)} %`;
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(heatmap(p.body.firstChild, {
      cols, rows: keys, values, min: 0, max, height: 240, fmt: pct, colFmt: (c) => f.monthYear(c.t), rowFmt: (k) => parkName(k), padLeft: 148,
      readout: p.readout, idle: `${f.monthYear(cols[0].t)} à ${f.monthYear(cols.at(-1).t)}, mois complets`, ariaLabel: "Facteur de charge mensuel par parc",
    }));
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend">${heatLegend(0, max, pct)}</div>`));
  }, { signal });
}

function renderYearly(p, history, signal, st) {
  load(p.body, history, (r) => {
    st.reset();
    const ys = r.data.years ?? {};
    const keys = Object.keys(ys).sort();
    if (!keys.length) return empty(p.body, "Aucune production publiée.");
    const cur = keys.at(-1);
    const base = f.parisMidnight(`${cur}-01-01`);
    const fmt = (v) => `${f.dec1(v / 1000)} TWh`;
    const series = keys.map((y, i) => ({
      label: y, fmt, cls: y === cur ? "s1 thick" : "s1",
      color: y === cur ? "var(--color-ink)" : `color-mix(in oklch, var(--ord-hi) ${Math.round((100 * i) / Math.max(1, keys.length - 2))}%, var(--ord-lo))`,
      points: ys[y].map(([d, v]) => [base + (d - 1) * DAY, v]),
    }));
    p.note.textContent = `TWh cumulés depuis le 1er janvier, ${keys[0]} à ${cur}`;
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(timeChart(p.body.firstChild, {
      x0: base, x1: base + 366 * DAY, height: 240, yFmt: (v) => f.dec1(v / 1000), series, readout: p.readout, tFmt: f.day,
      idle: `${cur} au ${f.day(series.at(-1).points.at(-1)[0])} <b>${fmt(ys[cur].at(-1)[1])}</b>`, ariaLabel: "Production éolienne en mer cumulée par année",
    }));
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend">${series.map((s) => `<span><i class="sw ln" style="--c: ${s.color}"></i>${s.label}</span>`).join("")}</div>`));
  }, { signal });
}
