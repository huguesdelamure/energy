// Thermique : centrales gaz, charbon, fioul et biomasse (production horaire par site), éolien en mer, parc face au
// prix, cumul annuel par combustible, indisponibilités REMIT.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { choice, empty, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const HOUR = 3600000;

// Plage libre (?du=&au=) : seul le panneau « Parc thermique et prix » la suit ; le reste décrit l'état actuel.
export const FREE_RANGE = true;

// Type de site (thermal/plants, thermal/outages) : libellé court, token de couleur.
const KINDS = {
  gaz: ["gaz", "--fuel-gaz"],
  charbon: ["charbon", "--fuel-charbon"],
  fioul: ["fioul", "--thermal-fioul"],
  biomasse: ["biomasse", "--fuel-bio"],
  autre: ["autre", "--fuel-autres"],
  stockage: ["batterie", "--fuel-autres"],
  eolien_mer: ["éolien en mer", "--fuel-eolien"],
};
const kindOf = (k) => KINDS[k] ?? [k || "?", "--color-muted"];
const kindTag = (k) => `<span class="tag tt" style="--pc: var(${kindOf(k)[1]})">${f.esc(kindOf(k)[0])}</span>`;

// Groupes du mur : clé, libellé, token, types de l'API. Les batteries (types « autre » et « stockage ») chargent en
// négatif ; elles ferment le mur.
const FUEL_GROUPS = [
  ["gaz", "gaz", "--fuel-gaz", ["gaz"]],
  ["charbon", "charbon", "--fuel-charbon", ["charbon"]],
  ["fioul", "fioul", "--thermal-fioul", ["fioul"]],
  ["biomasse", "biomasse", "--fuel-bio", ["biomasse"]],
  ["autres", "autres", "--fuel-autres", ["autre", "stockage"]],
];
const WIND_GROUPS = [["eolien", "éolien en mer", "--fuel-eolien", ["eolien_mer"]]];
const CHARGING = new Set(["autre", "stockage"]);

// Noms en capitales (RTE) en casse de titre : « PONT SUR SAMBRE » -> « Pont sur Sambre ».
// Sigles et noms à chiffres (DK6, CPCU, BESS AFD7) gardés en capitales.
const SMALL = new Set(["du", "de", "des", "les", "la", "le", "sur", "en", "et"]);
const ACRONYMS = new Set(["cpcu", "spem", "bess", "ccg", "tac", "edf"]);
function siteName(s) {
  return String(s ?? "").toLowerCase().replace(/\s+\)/g, ")").replace(/[a-zà-öø-ÿ0-9]+/g, (w, i, all) => {
    if (ACRONYMS.has(w) || /\d/.test(w)) return w.toUpperCase();
    if (w === "d" && all[i + 1] === "'") return w;
    if (i > 0 && SMALL.has(w) && all[i - 1] !== "(") return w;
    return w[0].toUpperCase() + w.slice(1);
  });
}
// Parcs éoliens : « FERME EOLIENNE DE VENT-DES-ILES » -> « Vent-des-Iles ».
const windName = (s) => siteName(String(s ?? "").replace(/^(FERME EOLIENNE|PARC EOLIEN EN MER) DE (LA )?(BAIE DE )?/i, ""));

// Fonctions d'arrêt d'un panneau (observateurs de taille) : remises à zéro à chaque retracé.
function stopper(all) {
  let fns = [];
  const s = { reset() { fns.forEach((fn) => fn?.()); fns = []; }, add(fn) { fns.push(fn); } };
  all.push(() => s.reset());
  return s;
}

export async function render(app, { signal }) {
  document.title = "Thermique, energy";
  const stops = [];
  const head = h('<div class="title"><h1>Thermique</h1><p>Gaz, charbon, fioul, biomasse et éolien en mer, site par site.</p></div>');
  const kpiSlot = h('<div class="kpis" aria-busy="true"><div class="kpi"><small>&nbsp;</small><span class="v skel" style="width:8ch">&nbsp;</span><span class="s">&nbsp;</span></div></div>');

  const wallP = panel({
    title: "Centrales thermiques",
    note: "MW, production horaire publiée par RTE, échelle de 0 à la capacité de chaque site",
    legend: '<span><i class="sw line"></i>Production horaire (négatif : charge des batteries)</span><span><i class="sw off"></i>Groupes indisponibles en ce moment (REMIT)</span>',
  });
  const windP = panel({ title: "Éolien en mer", note: "MW, production horaire, même fenêtre que les centrales" });
  const fleetP = panel({ title: "Parc thermique et prix", note: "" });
  const yearP = panel({ title: "Cumul annuel", note: "" });
  const outP = panel({ title: "Indisponibilités thermiques", note: "", readout: false });

  const g1 = h('<div class="grid one"></div>');
  g1.append(wallP.el);
  const g2 = h('<div class="grid even"></div>');
  g2.append(windP.el, yearP.el);
  const g3 = h('<div class="grid one"></div>');
  g3.append(fleetP.el);
  const g4 = h('<div class="grid one"></div>');
  g4.append(outP.el);
  app.append(head, kpiSlot, g1, g2, g3, g4);

  // Requêtes partagées : une seule requête tant qu'elle réussit ; un échec est oublié, pour que « Réessayer » relance
  // vraiment la requête. Une par fenêtre pour les centrales (indicateurs, mur et éolien en mer).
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
  renderPlants(wallP, windP, plants, hours, signal);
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
      const wind = sites.filter((s) => s.type === "eolien_mer");
      const wmw = wind.reduce((a, s) => a + Math.max(0, s.last ?? 0), 0);
      const known = wind.filter((s) => s.capacity > 0);
      const kcap = known.reduce((a, s) => a + s.capacity, 0);
      const kmw = known.reduce((a, s) => a + Math.max(0, s.last ?? 0), 0);
      items.push({ label: `Éolien en mer ${at}`, value: f.int(wmw), unit: "MW", sub: `${wind.length} parcs${kcap ? `, ${f.int((100 * kmw) / kcap)} % de la capacité connue` : ""}` });
    } else ["Gaz", "Charbon", "Fioul (pointe)", "Éolien en mer"].forEach((l) => items.push({ label: l, value: "–", sub: "données indisponibles" }));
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

// --- Mur des centrales et de l'éolien en mer ---------------------------------------------------------------------

// Graduations en MW : multiples ronds (100 à 1000, 4 traits au plus sous la capacité), plus la capacité. Sous zéro,
// mêmes multiples jusqu'au minimum de la fenêtre, seulement si ce minimum compte (une charge de batterie, pas le −1 MW
// des auxiliaires d'une centrale arrêtée).
function axis(cap, lo) {
  const step = [100, 200, 300, 400, 500, 1000].find((s) => cap / s <= 4) ?? 1000;
  const pos = [];
  for (let v = 0; v < cap * 0.88; v += step) pos.push(v);
  const neg = [];
  let bottom = 0;
  if (lo < -Math.max(20, 0.05 * cap)) {
    bottom = -Math.ceil(-lo / step) * step;
    for (let v = -step; v >= bottom; v -= step) neg.unshift(v);
  }
  return { ticks: [...neg, ...pos], bottom };
}

function renderPlants(wallP, windP, plants, initial, signal) {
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
    load(windP.body, () => plants(hours), (res) => {
      const sites = (res.data ?? []).filter((s) => s.type === "eolien_mer" && s.published);
      if (!sites.length || !res.meta.from || !res.meta.last) return empty(windP.body, "Aucune production éolienne en mer publiée sur la fenêtre.");
      const cap = sites.reduce((a, s) => a + (s.capacity ?? 0), 0);
      const unknown = sites.filter((s) => !(s.capacity > 0)).length;
      windP.note.textContent = `MW, ${sites.length} parcs, ${f.int(cap)} MW de capacité connue${unknown ? ` (${unknown} parc${unknown > 1 ? "s" : ""} sans capacité publiée, échelle sur son maximum)` : ""}, même fenêtre que les centrales`;
      drawWall(windP, sites, res.meta, { groups: WIND_GROUPS, hidden: [], name: windName, tag: false });
    }, { signal, rows: 4 });
  };
  draw();
}

function drawWall(p, sites, meta, { groups, hidden, name, tag = true }) {
  const t0 = t(meta.from), t1 = t(meta.last), now = t(meta.now);
  const n = Math.max(2, Math.round((t1 - t0) / HOUR) + 1);
  const times = Array.from({ length: n }, (_, i) => t0 + i * HOUR);
  const xFmt = t1 - t0 > 30 * HOUR ? f.day : f.hm;
  const xl = [times[0], times[Math.floor((n - 1) / 2)], times[n - 1]].map(xFmt);
  const groupOf = (type) => groups.find((g) => g[3].includes(type));

  const cells = sites.map((s, k) => {
    const vals = new Array(n).fill(null);
    for (const [a, v] of s.points ?? []) {
      const i = Math.round((t(a) - t0) / HOUR);
      if (i >= 0 && i < n) vals[i] = v;
    }
    const [lo, hi] = f.extent(vals, 0, 0);
    // Capacité absente (SALEUX, Ridens-de-Dieppe) : échelle sur le maximum de la fenêtre, sans trait ni pourcentage.
    const cap = s.capacity > 0 ? s.capacity : null;
    const scale = Math.max(cap ?? 0, hi, 50);
    const top = scale * 1.08;
    const ax = axis(cap ?? scale, lo);
    const y = (v) => (100 * (top - Math.max(ax.bottom, v)) / (top - ax.bottom)).toFixed(2);
    const on = (s.outages ?? []).filter((o) => t(o.start) <= now && now < t(o.end));
    const units = new Set(on.map((o) => o.unit));
    const back = on.length ? f.extent(on.map((o) => t(o.end)))[0] : null;
    // « arrêté » seulement si la puissance disponible est connue et nulle ; inconnue = « indisponible ».
    const stopped = on.every((o) => o.available != null && o.available <= 0);
    const nU = units.size, pl = nU > 1 ? "s" : "";
    const flag = nU ? `${nU} groupe${pl} ${stopped ? `arrêté${pl}` : `indisponible${pl}`}, retour ${f.day(back)}` : "";
    return { s, k, g: groupOf(s.type), vals, cap, top, y, ax, flag, last: vals.findLast((v) => v != null) ?? null };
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

  // Légende par groupe : nombre de sites, capacité, production à l'heure affichée.
  const used = groups.filter((g) => cells.some((c) => c.g === g));
  const leg = used.map((g) => {
    const m = cells.filter((c) => c.g === g);
    const cap = m.reduce((s, c) => s + (c.cap ?? 0), 0);
    return `<div class="lp" data-g="${f.esc(g[0])}" style="--pc: var(${g[2]})"><i aria-hidden="true"></i><b>${f.esc(g[1])}</b><span>${m.length} site${m.length > 1 ? "s" : ""}, ${f.int(cap)} MW</span><span class="gv"></span></div>`;
  }).join("");

  const html = cells.map((c) => {
    const { s, ax, y } = c;
    // Un trait trop près de la capacité (moins de 13 % de la hauteur) est omis : libellés lisibles.
    const ticks = c.cap ? [...ax.ticks.filter((v) => v <= 0 || (c.cap - v) / (c.top - ax.bottom) >= 0.13), c.cap] : ax.ticks;
    const d = path(c);
    const full = c.vals.every((v) => v != null);
    const kind = kindOf(s.type);
    const unitList = (s.units ?? []).map((u) => `${siteName(u.name)}${u.capacity ? ` ${f.int(u.capacity)} MW` : ""}`).join(", ");
    return `<div class="cell" data-k="${c.k}" title="${f.esc(siteName(s.site))}, ${f.esc(kind[0])}${unitList ? ` : ${f.esc(unitList)}` : ""}" style="--pc: var(${kind[1]})">
  <div class="ch"><b>${f.esc(name(s.site))}</b>${tag ? `<span class="tag">${f.esc(kind[0])}</span>` : ""}</div>
  <div class="cv"><span class="mw">–</span><span class="un">${c.cap ? `/ ${f.int(c.cap)} MW` : "MW"}</span><span class="pct"></span></div>
  <div class="flag">${f.esc(c.flag) || "&nbsp;"}</div>
  <div class="cg">${ticks.map((v) => `<span class="yl${v === c.cap ? " pnl" : ""}" style="top:${y(v)}%">${f.int(v)}</span>`).join("")}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${ticks.map((v) => `<line class="${v === 0 ? "z" : v === c.cap ? "g" : "g h"}" x1="0" x2="100" y1="${y(v)}" y2="${y(v)}"/>`).join("")}
      ${full && d ? `<path class="pf" d="${d}V${y(0)}H0Z"/>` : ""}
      <path class="pr" d="${d}"/>
      <line class="cur" x1="0" x2="0" y1="0" y2="100" visibility="hidden"/>
    </svg></div>
  <div class="xl"><span>${xl[0]}</span><span>${xl[1]}</span><span>${xl[2]}</span></div>
</div>`;
  }).join("");

  const hiddenCap = hidden.reduce((a, s) => a + (s.capacity ?? 0), 0);
  const nopub = hidden.length
    ? `<p class="tnopub">Sans production publiée par RTE, ${hidden.length} site${hidden.length > 1 ? "s" : ""}, ${f.int(hiddenCap)} MW : ${hidden
      .map((s) => `<b>${f.esc(siteName(s.site))}</b> ${f.esc(kindOf(s.type)[0])} ${s.capacity == null ? "–" : f.int(s.capacity)} MW`).join(", ")}.</p>`
    : "";
  p.body.innerHTML = `<div class="twall"><div class="wall-leg">${leg}</div><div class="wall">${html}</div></div>${nopub}`;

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
    let gen = 0, charge = 0;
    const sums = {};
    for (const c of cells) {
      const v = i == null ? c.last : c.vals[idx];
      const charging = v != null && v < 0 && CHARGING.has(c.s.type);
      c.mw.textContent = v == null ? "–" : f.int(v);
      c.mw.classList.toggle("neg", charging);
      c.pct.textContent = v == null ? "" : charging ? "en charge" : c.cap ? `${Math.round((100 * Math.max(0, v)) / c.cap)} %` : "";
      if (i == null) c.cur.setAttribute("visibility", "hidden");
      else { c.cur.setAttribute("x1", x); c.cur.setAttribute("x2", x); c.cur.setAttribute("visibility", "visible"); }
      const g = (sums[c.g[0]] ??= { gen: 0, charge: 0 });
      if (v > 0) { gen += v; g.gen += v; } else if (charging) { charge -= v; g.charge -= v; }
    }
    for (const el of grpEls) {
      const s = sums[el.dataset.g];
      el.querySelector(".gv").innerHTML = s ? `<b>${f.int(s.gen)}</b> MW${s.charge ? `, charge ${f.int(s.charge)} MW` : ""}` : "";
    }
    p.readout.innerHTML = `${i == null ? "Dernière heure publiée" : "Curseur"} <b>${f.dateTime(times[idx])}</b> production <b>${f.int(gen)} MW</b>${charge ? `, charge des batteries <b>${f.int(charge)} MW</b>` : ""}${i == null ? " ; survoler une courbe pour remonter le temps" : ""}`;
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

// --- Indisponibilités ----------------------------------------------------------------------------------------------

const PAGE = 50;

function renderOutages(p, outages, signal) {
  let scope = query().indispo === "en-cours" ? "en-cours" : "toutes";
  let term = "", limit = PAGE, data = [];
  const search = h('<input class="ctl-select" type="search" placeholder="site, groupe, motif" aria-label="Filtrer les indisponibilités">');
  const tools = h('<div class="tools"></div>');
  tools.append(search, choice("Étendue", [["toutes", "en cours et à venir"], ["en-cours", "en cours"]], scope, (v) => { scope = v; setQuery({ indispo: v === "toutes" ? null : v }); limit = PAGE; show(); }));
  p.tools.append(tools);
  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { term = search.value.trim().toLowerCase(); limit = PAGE; show(); }, 150); });
  signal.addEventListener("abort", () => clearTimeout(timer));
  const remark = (m) => {
    const r = (m.remarks || "").split(" --- ")[0].trim();
    return r === "-" ? "" : r;
  };
  const show = () => {
    let rows = scope === "en-cours" ? data.filter((m) => m.ongoing) : data;
    if (term) rows = rows.filter((m) => `${m.site} ${siteName(m.site)} ${m.unit} ${f.outageReason(m.reason)} ${kindOf(m.kind)[0]} ${m.remarks ?? ""}`.toLowerCase().includes(term));
    p.note.textContent = `${f.int(rows.length)} message${rows.length > 1 ? "s" : ""} REMIT, dernière version, du plus proche retour au plus lointain`;
    if (!rows.length) return empty(p.body, "Aucune indisponibilité pour ce filtre.");
    const shown = rows.slice(0, limit);
    const rest = rows.length - shown.length;
    p.body.innerHTML = `<div class="tbl-wrap"><table class="tbl dense"><thead><tr><th>Site</th><th>Groupe</th><th>Type</th><th>Début</th><th>Fin</th><th class="num">Durée</th><th class="num">Dispo. MW</th><th class="num">Capacité</th><th>Motif</th><th>Remarques</th></tr></thead><tbody>${shown
      .map((m) => {
        const s = t(m.start), e = t(m.end), r = remark(m);
        return `<tr${m.ongoing ? "" : ' class="muted"'}><td>${f.esc(siteName(m.site))}</td><td>${f.esc(siteName(m.unit))}</td><td>${kindTag(m.kind)}</td><td class="num">${f.dateTime(s)}</td><td class="num">${f.dateTime(e)}</td><td class="num">${f.duration(e - s)}</td><td class="num">${f.int(m.available)}</td><td class="num">${f.int(m.capacity)}</td><td>${m.type && m.type !== "PLANNED" ? '<span class="tag forced">fortuit</span> ' : ""}${f.esc(f.outageReason(m.reason))}</td><td class="wrap">${r ? `<div class="clamp" title="${f.esc(r)}">${f.esc(r)}</div>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div>${rest > 0 ? `<div class="pb"><button class="btn" type="button">Afficher ${f.int(Math.min(rest, PAGE))} de plus (${f.int(rest)} restants)</button></div>` : ""}`;
    p.body.querySelector(".pb .btn")?.addEventListener("click", () => { limit += PAGE; show(); });
  };
  load(p.body, outages, (r) => {
    // Tri par fin (instants, les décalages +01:00 et +02:00 se mélangent), en cours d'abord à fin égale.
    data = (r.data ?? []).slice().sort((a, b) => (Date.parse(a.end) || Infinity) - (Date.parse(b.end) || Infinity) || (b.ongoing - a.ongoing));
    show();
  }, { signal, rows: 8 });
}
