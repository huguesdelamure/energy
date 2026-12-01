// Thermique : centrales gaz, charbon, fioul et biomasse (production horaire par site), parc face au
// prix, cumul annuel par combustible, indisponibilités REMIT.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { drawWall, renderOutages, siteName, stopper } from "../lib/sitewall.js";
import { choice, empty, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const HOUR = 3600000;

// Plage libre (?du=&au=) : seul le panneau « Parc thermique et prix » la suit ; le reste décrit l'état actuel.
export const FREE_RANGE = true;

// Groupes du mur : clé, libellé, token, types de l'API. Les batteries (types « autre » et « stockage ») chargent en
// négatif ; elles ferment le mur.
const FUEL_GROUPS = [
  ["gaz", "gaz", "--fuel-gaz", ["gaz"]],
  ["charbon", "charbon", "--fuel-charbon", ["charbon"]],
  ["fioul", "fioul", "--thermal-fioul", ["fioul"]],
  ["biomasse", "biomasse", "--fuel-bio", ["biomasse"]],
  ["autres", "autres", "--fuel-autres", ["autre", "stockage"]],
];
export async function render(app, { signal }) {
  document.title = "Thermique, energy";
  const stops = [];
  const head = h('<div class="title"><h1>Thermique</h1><p>Gaz, charbon, fioul, biomasse et batteries, site par site.</p></div>');
  const kpiSlot = h('<div class="kpis" aria-busy="true"><div class="kpi"><small>&nbsp;</small><span class="v skel" style="width:8ch">&nbsp;</span><span class="s">&nbsp;</span></div></div>');

  const wallP = panel({
    title: "Centrales thermiques",
    note: "MW, production horaire publiée par RTE, échelle de 0 à la capacité de chaque site",
    legend: '<span><i class="sw line"></i>Production horaire (négatif : charge des batteries)</span><span><i class="sw off"></i>Groupes indisponibles en ce moment (REMIT)</span>',
  });
  const fleetP = panel({ title: "Parc thermique et prix", note: "" });
  const yearP = panel({ title: "Cumul annuel", note: "" });
  const outP = panel({ title: "Indisponibilités thermiques", note: "", readout: false });

  const g1 = h('<div class="grid one"></div>');
  g1.append(wallP.el);
  const g2 = h('<div class="grid one"></div>');
  g2.append(yearP.el);
  const g3 = h('<div class="grid one"></div>');
  g3.append(fleetP.el);
  const g4 = h('<div class="grid one"></div>');
  g4.append(outP.el);
  app.append(head, kpiSlot, g1, g3, g2, g4);

  // Requêtes partagées : une seule requête tant qu'elle réussit ; un échec est oublié, pour que « Réessayer » relance
  // vraiment la requête. Une par fenêtre pour les centrales (indicateurs et mur).
  const shared = (endpoint, params) => {
    let p = null;
    return () => (p ??= get(endpoint, params, signal).catch((e) => { p = null; throw e; }));
  };
  const plantsBy = {};
  const plants = (hours) => (plantsBy[hours] ??= shared("thermal/plants", { hours }))();
  const outages = shared("thermal/outages", {});
  const yearly = shared("thermal/yearly", {});

  const hours = ["24", "72", "168"].includes(query().mur) ? query().mur : "24";
  renderKpis(kpiSlot, () => plants(hours), outages, signal);
  renderPlants(wallP, plants, hours, signal);
  renderFleet(fleetP, signal, stopper(stops));
  renderYearly(yearP, yearly, signal, stopper(stops));
  renderOutages(outP, outages, signal);

  return () => stops.forEach((s) => s());
}

// --- Indicateurs ---------------------------------------------------------------------------------------------------

function renderKpis(slot, plants, outages, signal) {
  Promise.allSettled([plants(), outages()]).then(([p, o]) => {
    if (signal.aborted) return;
    const items = [];
    if (p.status === "fulfilled") {
      const sites = (p.value.data ?? []).filter((s) => s.published);
      const last = p.value.meta.last;
      const fresh = document.getElementById("fresh");
      if (fresh) fresh.innerHTML = last ? `RTE <b>${f.dateTime(last)}</b>` : "";
      const at = last ? f.hm(last) : "";
      // Production positive seulement : les auxiliaires d'une centrale à l'arrêt consomment 1 MW (valeur −1).
      const fuel = (type, label) => {
        const m = sites.filter((s) => s.type === type);
        const mw = m.reduce((a, s) => a + Math.max(0, s.last ?? 0), 0);
        const cap = m.reduce((a, s) => a + (s.capacity ?? 0), 0);
        const on = m.filter((s) => (s.last ?? 0) > 20).length;
        return { label: `${label} ${at}`, value: f.int(mw), unit: "MW", sub: `${on} en marche sur ${m.length}, ${f.int(cap ? (100 * mw) / cap : 0)} % de ${f.dec1(cap / 1000)} GW` };
      };
      items.push(fuel("gaz", "Gaz"), fuel("charbon", "Charbon"), fuel("fioul", "Fioul (pointe)"));
    } else ["Gaz", "Charbon", "Fioul (pointe)"].forEach((l) => items.push({ label: l, value: "–", sub: "données indisponibles" }));
    if (o.status === "fulfilled") {
      const on = (o.value.data ?? []).filter((m) => m.ongoing);
      const eics = new Set(on.map((m) => m.eic || m.unit));
      // Puissance disponible inconnue : message compté, MW non (on ne suppose pas un arrêt complet).
      // Un groupe visé par plusieurs messages en cours compte une fois : on garde son indisponibilité la plus forte.
      const byUnit = new Map();
      for (const m of on) {
        if (m.available == null) continue;
        const k = m.eic || m.unit, v = Math.max(0, (m.capacity ?? 0) - m.available);
        byUnit.set(k, Math.max(byUnit.get(k) ?? 0, v));
      }
      const mw = [...byUnit.values()].reduce((a, b) => a + b, 0);
      items.push({ label: "Indisponibilités en cours", value: f.int(eics.size), unit: "groupes", sub: `${f.int(mw)} MW indisponibles, REMIT`, hot: eics.size > 0 });
    } else items.push({ label: "Indisponibilités en cours", value: "–", sub: "données indisponibles" });
    slot.replaceWith(kpis(items));
  });
}

// --- Mur des centrales ---------------------------------------------------------------------

function renderPlants(wallP, plants, initial, signal) {
  let hours = initial;
  const tools = h('<div class="tools"></div>');
  tools.append(choice("Fenêtre", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ mur: v === "24" ? null : v }); draw(); }));
  wallP.tools.append(tools);
  const draw = () => {
    load(wallP.body, () => plants(hours), (res) => {
      const types = new Set(FUEL_GROUPS.flatMap((g) => g[3]));
      const all = (res.data ?? []).filter((s) => types.has(s.type));
      const sites = all.filter((s) => s.published);
      if (!sites.length || !res.meta.from || !res.meta.last) return empty(wallP.body, "Aucune production publiée sur la fenêtre.");
      drawWall(wallP, sites, res.meta, { groups: FUEL_GROUPS, hidden: all.filter((s) => !s.published), name: siteName });
    }, { signal, rows: 6 });
  };
  draw();
}

// --- Parc thermique et prix ----------------------------------------------------------------------------------------

const FLEET_PERIODS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365]];
// Couches empilées, du bas vers le haut : le gaz, dominant, garde sa forme exacte sur l'axe.
const FLEET_KEYS = [["gaz", "gaz", "--fuel-gaz"], ["charbon", "charbon", "--fuel-charbon"], ["fioul", "fioul", "--thermal-fioul"], ["autres", "biomasse", "--fuel-bio"]];

function renderFleet(p, signal, st) {
  let period = FLEET_PERIODS.some(([k]) => k === query().parc) ? query().parc : "7j";
  const fr = freeRange();
  if (!fr) p.tools.append(choice("Période", FLEET_PERIODS.map(([k, l]) => [k, l]), period, (v) => { period = v; setQuery({ parc: v === "7j" ? null : v }); draw(); }));
  const draw = () => {
    st.reset();
    // Fin arrondie à l'heure suivante : URL stable d'un affichage à l'autre, donc servie par le cache de l'API.
    const now = Math.ceil(Date.now() / HOUR) * HOUR;
    const from = fr ? fr.from : new Date(now - FLEET_PERIODS.find(([k]) => k === period)[2] * DAY);
    const to = fr ? fr.to : new Date(now);
    if (fr && fr.to - fr.from > 400 * DAY) {
      p.note.textContent = `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}`;
      p.el.querySelector(".legend")?.remove();
      return empty(p.body, "Période trop longue pour ce panneau.", "400 jours au plus : raccourcir la période libre.");
    }
    load(p.body, () => get("thermal/fleet", { from: from.toISOString(), to: to.toISOString() }, signal), (res) => {
      const d = res.data ?? {};
      const times = (d.times ?? []).map(t);
      const ser = d.series ?? {};
      const price = d.price ?? [];
      const col = (k) => ser[k] ?? [];
      // Derniers pas sans aucune production publiée (le prix du lendemain arrive avant) : hors de l'empilement.
      let m = times.length;
      while (m > 0 && FLEET_KEYS.every(([k]) => col(k)[m - 1] == null)) m--;
      if (!m) { p.el.querySelector(".legend")?.remove(); return empty(p.body, "Aucune production thermique publiée sur la période."); }
      const hourly = res.meta.step !== "day";
      const x0 = times[0], x1 = times.at(-1) + (hourly ? HOUR : DAY);
      const mw = (v) => `${f.int(v)} MW`;
      const eur = (v) => `${f.dec1(v)} €/MWh`;
      const label = fr ? `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}` : `${FLEET_PERIODS.find(([k]) => k === period)[1]} glissants`;
      p.note.textContent = `${label}, ${hourly ? "moyennes horaires" : "moyennes journalières : au-delà de 92 jours, l’API passe au pas journalier"}, France`;

      // Empilement : une valeur absente compte pour 0 dans la hauteur, mais la lecture affiche « – ».
      const tops = [];
      let base = new Array(m).fill(0);
      for (const [k] of FLEET_KEYS) {
        base = base.map((b, i) => b + (col(k)[i] ?? 0));
        tops.push(base);
      }
      const total = tops.at(-1);
      const [, tMax] = f.extent(total, 0, 0);
      const [pLo, pHi] = f.extent(price, 0, 0);
      const nul = times.map((x) => [x, null]);
      const layers = FLEET_KEYS.map(([k, l, c], j) => ({
        label: l, cls: "layer", color: `var(${c})`, fill: `color-mix(in oklch, var(${c}) 85%, var(--color-paper-2))`,
        points: times.slice(0, m).map((x, i) => [x, tops[j][i]]), own: col(k), fmt: mw,
      })).reverse(); // de la plus haute à la plus basse : chacune recouvre le bas de la précédente
      const totalS = { label: "total", cls: "s1", color: "var(--color-ink)", points: times.slice(0, m).map((x, i) => [x, total[i]]), fmt: mw };
      // Lecture commune : chaque graphique porte aussi les valeurs de l'autre (séries non tracées, lues par « own »).
      const prodSeries = [...layers, totalS, { points: nul, label: "prix", fmt: eur, own: price }];
      const priceSeries = [
        ...FLEET_KEYS.map(([k, l]) => ({ points: nul, label: l, fmt: mw, own: col(k) })),
        { points: nul, label: "total", fmt: mw, own: times.map((x, i) => (i < m ? total[i] : null)) },
        { points: times.map((x, i) => [x, price[i] ?? null]), cls: "s1", color: "var(--color-ink-2)", label: "prix", fmt: eur },
      ];
      p.el.querySelector(".legend")?.remove();
      p.el.append(h(`<div class="legend">${FLEET_KEYS.map(([, l, c]) => `<span><i class="sw" style="--c: color-mix(in oklch, var(${c}) 85%, var(--color-paper-2))"></i>${f.esc(l)}</span>`).join("")}<span><i class="sw ln" style="--c: var(--color-ink)"></i>Total</span><span><i class="sw ln" style="--c: var(--color-ink-2)"></i>Prix day-ahead France (€/MWh)</span></div>`));
      p.body.innerHTML = '<div class="tchart-lbl">Production thermique empilée, MW</div><div class="pb chart" data-c="prod"></div><div class="tchart-lbl">Prix day-ahead, €/MWh</div><div class="pb chart" data-c="price"></div>';
      const tFmt = hourly ? f.dateTime : f.date;
      const li = m - 1;
      const idle = `Dernier pas <b>${tFmt(times[li])}</b> ${FLEET_KEYS.map(([k, l]) => `${f.esc(l)} <b>${col(k)[li] == null ? "–" : mw(col(k)[li])}</b>`).join(" ")} total <b>${mw(total[li])}</b> prix <b>${price[li] == null ? "–" : eur(price[li])}</b> ; survoler pour lire`;
      st.add(timeChart(p.body.querySelector('[data-c="prod"]'), {
        x0, x1, yMax: Math.max(1, tMax) * 1.05, height: 220, yFmt: f.int,
        series: prodSeries, readout: p.readout, tFmt, idle, ariaLabel: "Production thermique empilée par combustible",
      }));
      st.add(timeChart(p.body.querySelector('[data-c="price"]'), {
        x0, x1, yMin: Math.min(0, pLo) * 1.05, yMax: Math.max(1, pHi) * 1.05, height: 120, yFmt: f.int, refs: pLo < 0 ? [{ v: 0 }] : [],
        series: priceSeries, readout: p.readout, tFmt, idle, ariaLabel: "Prix day-ahead en France",
      }));
    }, { signal });
  };
  draw();
}

// --- Cumul annuel --------------------------------------------------------------------------------------------------

const YTYPES = [["total", "total"], ["gaz", "gaz"], ["charbon", "charbon"], ["fioul", "fioul"]];

function renderYearly(p, yearly, signal, st) {
  let what = YTYPES.some(([k]) => k === query().cumul) ? query().cumul : "total";
  p.tools.append(choice("Combustible", YTYPES, what, (v) => { what = v; setQuery({ cumul: v === "total" ? null : v }); draw(); }));
  const draw = () => load(p.body, yearly, (r) => {
    st.reset();
    const d = r.data ?? {};
    const col = (d.columns ?? []).indexOf(what);
    const keys = Object.keys(d.years ?? {}).sort().filter((y) => d.years[y]?.length);
    if (col < 0 || !keys.length) { p.el.querySelector(".legend")?.remove(); return empty(p.body, "Cumul annuel pas encore calculé."); }
    const cur = keys.at(-1);
    const base = f.parisMidnight(`${cur}-01-01`);
    const n = keys.length;
    // Unité selon l'ordre de grandeur : le fioul et le charbon récents restent sous 1 TWh par an.
    const [, max] = f.extent(keys.flatMap((y) => d.years[y].map((x) => x[col])), 0, 0);
    const twh = max >= 10000;
    const fmt = twh ? (v) => `${f.dec1(v / 1000)} TWh` : (v) => `${f.int(v)} GWh`;
    const series = keys.map((y, i) => ({
      label: y,
      color: y === cur ? "var(--color-ink)" : `color-mix(in oklch, var(--ord-hi) ${Math.round((100 * i) / Math.max(1, n - 2))}%, var(--ord-lo))`,
      cls: y === cur ? "s1 thick" : "s1",
      fmt,
      points: d.years[y].filter((x) => x[col] != null).map((x) => [base + (x[0] - 1) * DAY, x[col]]),
    })).filter((s) => s.points.length);
    if (!series.length) { p.el.querySelector(".legend")?.remove(); return empty(p.body, "Cumul annuel pas encore calculé."); }
    const curS = series.find((s) => s.label === cur);
    const lastDoy = d.years[cur].at(-1)[0];
    const prevAt = d.years[String(+cur - 1)]?.find((x) => x[0] === lastDoy)?.[col];
    const label = YTYPES.find(([k]) => k === what)[1];
    p.note.textContent = `${twh ? "TWh" : "GWh"} cumulés depuis le 1er janvier, ${label}, ${keys[0]}–${cur}`;
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend"><span><i class="sw ln" style="--c: var(--color-ink)"></i>${cur}</span><span><i class="sw" style="background: linear-gradient(90deg, var(--ord-lo), var(--ord-hi))"></i>${keys[0]} à ${+cur - 1}, du plus ancien (atténué) au plus récent</span></div>`));
    p.body.innerHTML = '<div class="pb chart"></div>';
    st.add(timeChart(p.body.firstChild, {
      x0: base, x1: base + 366 * DAY, height: 240, yFmt: twh ? (v) => f.int(v / 1000) : f.int, series, readout: p.readout, tFmt: f.day,
      idle: curS ? `${cur} au ${f.day(curS.points.at(-1)[0])} <b>${fmt(curS.points.at(-1)[1])}</b>${prevAt != null ? ` ; ${+cur - 1} à la même date <b>${fmt(prevAt)}</b>` : ""}` : "&nbsp;",
      ariaLabel: "Production thermique cumulée depuis le 1er janvier, par année",
    }));
  }, { signal });
  draw();
}
