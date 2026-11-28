// Unités : production par unité en France (RTE) et en Europe (ENTSO-E), variations, facteur de charge.
// Couvre les dashboards Grafana « Units generation variations », « Production per unit » et « Units charge factor
// duration curve and distribution ».
import { get, t } from "../lib/api.js";
import { deltaBars } from "../lib/bars.js";
import { lin, responsive, svgEl, timeChart, timeTicks, yTicks } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { choice, freeRange, empty, h, load, panel, query, setQuery } from "../lib/ui.js";
import { xyChart } from "../lib/xy.js";

const DAY = 86400000;
export const PTYPE_FR = {
  biomass: "biomasse", energy_storage: "stockage", fossil_brown_coal_lignite: "lignite", fossil_coal_derived_gas: "gaz de houille",
  fossil_gas: "gaz", fossil_hard_coal: "charbon", fossil_oil: "fioul", fossil_oil_shale: "schiste bitumineux", fossil_peat: "tourbe",
  geothermal: "géothermie", hydro_pumped_storage: "STEP", hydro_run_of_river_and_poundage: "hydraulique fil de l’eau",
  hydro_water_reservoir: "hydraulique lacs", marine: "énergies marines", nuclear: "nucléaire", other: "autre",
  other_renewable: "autre renouvelable", solar: "solaire", waste: "déchets", wind_offshore: "éolien en mer", wind_onshore: "éolien terrestre",
};
const COUNTRIES = ["AL", "AT", "BA", "BE", "BG", "CH", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GE", "GR", "HR", "HU", "IE", "IT", "LT", "LV", "MD", "ME", "MK", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "UA", "XK"];
const RTE_PERIODS = [["2j", "2 j", 2], ["7j", "7 j", 7], ["31j", "31 j", 31]];
const EU_PERIODS = [["14j", "14 j", 14], ["90j", "90 j", 90], ["1a", "1 an", 365]];
// Défauts du dashboard « Units charge factor duration curve » : RODRI (solaire ES), Banc de Guérande 1 (éolien en mer FR), Penly 2.
const DEFAULT_UNITS = ["18W000000000AI2L", "17W0000014455651", "17W100P100P0144L"];
const COLORS = 6;
// Au-delà de 6 unités : même couleur, autre motif de trait (classes z* d'app.css), puis remplissage plus clair en cumul.
const MOTIFS = ["", "zdash", "zdot", "zmix", "zlong"];
const DASHARRAY = { zdash: "6 4", zdot: "1.5 3", zmix: "10 3 2 3", zlong: "14 5" };
const color = (i) => (i < COLORS ? `var(--cat-${i + 1})` : "var(--color-series-3)");

// Plage libre (?du=&au=) : production et variations RTE (31 jours au plus), unités ENTSO-E.
export const FREE_RANGE = true;

export async function render(app, { signal }) {
  document.title = "Unités de production, energy";
  const q = query();
  app.append(h('<div class="title"><h1>Unités</h1><p>Production par unité : France (RTE, toutes filières) et Europe (ENTSO-E, unités de plus de 100 MW).</p></div>'));
  renderRte(app, q, signal);
  renderEntsoe(app, q, signal);
}

// --- France, RTE -----------------------------------------------------------------------------------------------

function renderRte(app, q, signal) {
  let ptype = q.type || "nuclear";
  let period = RTE_PERIODS.find((p) => p[0] === q.periode) ? q.periode : "2j";
  let focus = q.unite || null;

  const lines = panel({ title: "Production par unité, France", note: "MW, pas horaire, RTE" });
  const deltas = panel({ title: "Variations d’une heure à l’autre", note: "MW, une unité par segment ; au survol, les variations de plus de 5 MW" });
  deltas.readout.classList.add("wrap");
  const stats = panel({ title: "Unités sur la période", note: "MW ; cliquer une ligne pour la suivre sur le graphique", readout: false });
  const typeSel = h('<select class="ctl-select" aria-label="Filière"></select>');
  const tools = h('<div class="tools"></div>');
  tools.append(typeSel, choice("Période", RTE_PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); }));
  lines.tools.append(tools);
  const grid = h('<div class="grid one"></div>');
  grid.append(lines.el, deltas.el, stats.el);
  app.append(h('<h2 class="section">France, unités RTE</h2>'), grid);

  get("units/rte/types", {}, signal).then((r) => {
    typeSel.innerHTML = r.data.map((p) => `<option value="${p}"${p === ptype ? " selected" : ""}>${f.esc(PTYPE_FR[p] ?? p)}</option>`).join("");
  });
  typeSel.addEventListener("change", () => { ptype = typeSel.value; focus = null; setQuery({ type: ptype, unite: null }); draw(); });

  let res = null;
  const drawLines = () => {
    const units = res.data.units;
    lines.note.textContent = `MW, pas horaire, ${units.length} unités ${PTYPE_FR[ptype] ?? ptype}${res.meta.type_filter_exact ? "" : " (liste des unités d’après leurs messages REMIT)"}`;
    lines.body.innerHTML = '<div class="pb chart"></div>';
    multiLines(lines.body.firstChild, units.map((u) => ({ name: u.name, points: u.points.map(([a, v]) => [t(a), v]) })), focus, lines.readout);
    stats.body.innerHTML = `<div class="tbl-wrap"><table class="tbl utbl"><thead><tr><th>Unité</th><th class="num">Moyenne</th><th class="num">Min</th><th class="num">Max</th><th class="num">Étendue</th><th class="num">Dernière</th></tr></thead><tbody>${units
      .slice()
      .sort((a, b) => (b.mean ?? 0) - (a.mean ?? 0))
      .map((u) => `<tr data-n="${f.esc(u.name)}"${u.name === focus ? ' class="sel"' : ""}${(u.last ?? 0) < 20 ? ' data-low=""' : ""}><td>${f.esc(f.unitName(u.name))}</td><td class="num">${f.int(u.mean)}</td><td class="num">${f.int(u.min)}</td><td class="num">${f.int(u.max)}</td><td class="num">${f.int(u.range)}</td><td class="num">${f.int(u.last)}</td></tr>`)
      .join("")}</tbody></table></div>`;
  };
  stats.body.addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-n]");
    if (!tr) return;
    focus = focus === tr.dataset.n ? null : tr.dataset.n;
    setQuery({ unite: focus });
    drawLines();
  });

  function draw() {
    const days = RTE_PERIODS.find((p) => p[0] === period)[2];
    const fr = freeRange();
    const to = fr?.to ?? new Date(), from = fr?.from ?? new Date(to - days * DAY);
    const p = { type: ptype, from: from.toISOString(), to: to.toISOString() };
    load(lines.body, () => get("units/rte", p, signal), (r) => {
      res = r;
      if (!r.data.units.length) {
        stats.body.innerHTML = "";
        return empty(lines.body, "Aucune production publiée pour cette filière sur la période.");
      }
      drawLines();
    }, { signal });
    load(deltas.body, () => get("units/rte/delta", p, signal), (r) => {
      const steps = r.data.steps.map((s) => ({ t: t(s.time), units: s.units }));
      if (!steps.length) return empty(deltas.body, "Aucune variation sur la période.");
      deltas.body.innerHTML = '<div class="pb chart"></div>';
      deltaBars(deltas.body.firstChild, { steps, readout: deltas.readout, idle: "Survoler une heure pour lire les unités qui ont varié." });
    }, { signal });
  }
  draw();
}

// Toutes les unités en traits fins ; l'unité suivie en couleur ; au survol : heure, total et unité suivie.
function multiLines(container, units, focus, readout) {
  const all = units.flatMap((u) => u.points);
  const [x0, x1] = f.extent(all.map((p) => p[0]));
  const yMax = Math.max(1, ...all.map((p) => p[1] ?? 0)) * 1.05;
  const height = 280, pad = { l: 44, r: 8, t: 8, b: 18 };
  const times = [...new Set(all.map((p) => p[0]))].sort((a, b) => a - b);
  const byT = new Map(times.map((x) => [x, 0]));
  for (const p of all) byT.set(p[0], byT.get(p[0]) + (p[1] ?? 0));
  const fu = units.find((u) => u.name === focus);
  return responsive(container, (w) => {
    const sx = lin(x0, x1, pad.l, w - pad.r), sy = lin(0, yMax, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": "Production par unité" });
    for (const v of yTicks(0, yMax, 4)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = f.int(v);
      svg.append(tx);
    }
    for (const [tt, label] of timeTicks(x0, x1, w - pad.l)) {
      const tx = svgEl("text", { x: sx(tt) + 3, y: height - 4 });
      tx.textContent = label;
      svg.append(tx);
    }
    // Trait coupé aux heures manquantes (plus de 90 min entre deux points) : pas de diagonale à travers un trou.
    const path = (pts) => {
      let d = "", prev = null;
      for (const [x, y] of pts) {
        if (y == null) { prev = null; continue; }
        d += `${prev != null && x - prev <= 5400000 ? "L" : "M"}${sx(x).toFixed(1)},${sy(y).toFixed(1)}`;
        prev = x;
      }
      return d;
    };
    const g = svgEl("g", { class: "ufaint" });
    for (const u of units) if (u !== fu) g.append(svgEl("path", { d: path(u.points) }));
    svg.append(g);
    if (fu) svg.append(svgEl("path", { class: "ufocus", d: path(fu.points) }));
    const cursor = svgEl("line", { class: "cursor", y1: pad.t, y2: height - pad.b, visibility: "hidden" });
    const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
    svg.append(cursor, hit);
    const idle = fu ? `Unité suivie : <b>${f.esc(f.unitName(fu.name))}</b>` : `${units.length} unités ; cliquer une ligne du tableau pour en suivre une.`;
    readout.innerHTML = idle;
    hit.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const x = x0 + (((e.clientX - r.left) * (w / r.width) - pad.l) / (w - pad.l - pad.r)) * (x1 - x0);
      const tt = times.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a), times[0]);
      cursor.setAttribute("x1", sx(tt));
      cursor.setAttribute("x2", sx(tt));
      cursor.setAttribute("visibility", "visible");
      const fv = fu?.points.find((p) => p[0] === tt)?.[1];
      const running = units.filter((u) => (u.points.find((p) => p[0] === tt)?.[1] ?? 0) > 20).length;
      readout.innerHTML = `<b>${f.dateTime(tt)}</b> total <b>${f.int(byT.get(tt))} MW</b>, ${running} unités à plus de 20 MW${fu ? ` ; ${f.esc(f.unitName(fu.name))} <b>${f.int(fv)} MW</b>` : ""}`;
    });
    hit.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); readout.innerHTML = idle; });
    return svg;
  });
}

// --- Europe, ENTSO-E -------------------------------------------------------------------------------------------

function renderEntsoe(app, q, signal) {
  let countries = (q.pays || "DK,FR,ES").split(",").filter((c) => COUNTRIES.includes(c));
  let types = (q.filieres || "solar,wind_offshore,nuclear").split(",").filter((p) => PTYPE_FR[p]);
  let units = (q.unites || DEFAULT_UNITS.join(",")).split(",").filter(Boolean);
  let period = EU_PERIODS.find((p) => p[0] === q.duree) ? q.duree : "90j";
  let loess = q.loess === "1";
  let stacked = q.cumul === "1";
  let catalog = [];

  const pick = panel({ title: "Choix des unités", note: "pays et filières, puis jusqu’à 30 unités", readout: false });
  const prod = panel({ title: "Production par unité, Europe", note: "MW, pas publié (15 à 60 min), 92 jours au plus" });
  const dur = panel({ title: "Monotones du facteur de charge", note: "part du temps où le facteur de charge est dépassé" });
  const hist = panel({ title: "Distribution du facteur de charge", note: "densité ; aire constante quel que soit le nombre de mesures" });
  const st = panel({ title: "Statistiques", note: "", readout: false });
  prod.tools.append(
    choice("Affichage", [["0", "par unité"], ["1", "cumulée"]], stacked ? "1" : "0", (v) => { stacked = v === "1"; setQuery({ cumul: stacked ? "1" : null }); paintProd(); }),
    choice("Période", EU_PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ duree: v }); draw(); }),
  );
  hist.tools.append(choice("Lissage", [["0", "brut"], ["1", "LOESS"]], loess ? "1" : "0", (v) => { loess = v === "1"; setQuery({ loess: loess ? "1" : null }); draw(); }));

  pick.body.innerHTML = `<div class="upick">
    <fieldset><legend>Pays</legend><div class="chips">${COUNTRIES.map((c) => `<label><input type="checkbox" name="c" value="${c}"${countries.includes(c) ? " checked" : ""}> ${c}</label>`).join("")}</div></fieldset>
    <fieldset><legend>Filières</legend><div class="chips">${Object.entries(PTYPE_FR).filter(([k]) => k !== "energy_storage").map(([k, l]) => `<label><input type="checkbox" name="p" value="${k}"${types.includes(k) ? " checked" : ""}> ${f.esc(l)}</label>`).join("")}</div></fieldset>
    <fieldset><legend>Unités <span class="cnt"></span></legend><input class="ctl-select ufilter" type="search" placeholder="filtrer par nom" aria-label="Filtrer les unités"><div class="ulist"></div></fieldset>
  </div>`;
  const list = pick.body.querySelector(".ulist");
  const filter = pick.body.querySelector(".ufilter");
  const cnt = pick.body.querySelector(".cnt");
  const drawList = () => {
    const term = filter.value.trim().toLowerCase();
    // Unités choisies en tête, puis le catalogue filtré.
    const shown = [...catalog.filter((u) => units.includes(u.eic)), ...catalog.filter((u) => !units.includes(u.eic) && (!term || u.label.toLowerCase().includes(term)))];
    cnt.textContent = `${units.length} choisie${units.length > 1 ? "s" : ""} sur ${catalog.length}`;
    list.innerHTML = shown.length
      ? shown.map((u) => `<label><input type="checkbox" name="u" value="${f.esc(u.eic)}"${units.includes(u.eic) ? " checked" : ""}${!units.includes(u.eic) && units.length >= 30 ? " disabled" : ""}> ${f.esc(u.label)}</label>`).join("")
      : '<span class="muted">Aucune unité pour ces pays et filières.</span>';
  };
  const loadCatalog = () => get("units/entsoe/list", { countries: countries.join(","), types: types.join(",") }, signal).then((r) => { catalog = r.data; drawList(); paintProd(); }); // couleurs : ordre lu dans le catalogue
  filter.addEventListener("input", drawList);
  pick.body.addEventListener("change", (e) => {
    const i = e.target;
    if (i.name === "c" || i.name === "p") {
      countries = [...pick.body.querySelectorAll('input[name="c"]:checked')].map((x) => x.value);
      types = [...pick.body.querySelectorAll('input[name="p"]:checked')].map((x) => x.value);
      setQuery({ pays: countries.join(","), filieres: types.join(",") });
      loadCatalog();
    } else if (i.name === "u") {
      units = i.checked ? [...units, i.value] : units.filter((x) => x !== i.value);
      setQuery({ unites: units.join(",") });
      drawList();
      draw();
    }
  });

  const grid = h('<div class="grid one"></div>');
  const two = h('<div class="grid even"></div>');
  two.append(dur.el, hist.el);
  grid.append(pick.el, prod.el, two, st.el);
  app.append(h('<h2 class="section">Europe, unités ENTSO-E</h2>'), grid);
  loadCatalog();

  // Style d'une unité selon son rang dans la sélection : couleur (6), puis motif de trait.
  const styleOf = (i) => ({ color: color(i % COLORS), motif: MOTIFS[Math.floor(i / COLORS)] ?? "", shade: 0.85 - 0.18 * Math.floor(i / COLORS) });
  let lastProd = null, stopProd = null;
  function paintProd() {
    stopProd?.(); // observateur de redimensionnement du tracé précédent
    stopProd = null;
    const ser = lastProd;
    if (!ser) return;
    prod.el.querySelector(".legend")?.remove();
    if (!ser.length) return empty(prod.body, "Aucune production publiée pour ces unités sur la période.");
    // Le nom renvoyé est le nom d'unité ; on retrouve l'ordre de sélection par le catalogue.
    const order = (name) => Math.max(0, units.findIndex((e) => (catalog.find((c) => c.eic === e)?.label || "").startsWith(`${name} (`)));
    const list = ser.map((s) => ({ s, i: order(s.name) })).sort((a, b) => a.i - b.i);
    prod.body.innerHTML = '<div class="pb chart"></div>';
    prod.el.querySelector(".legend")?.remove();
    const pts = ser.flatMap((s) => s.points.map((p) => t(p[0])));
    const [x0, x1] = f.extent(pts);
    if (!stacked) {
      prod.note.textContent = "MW, pas publié (15 à 60 min), 92 jours au plus";
      stopProd = timeChart(prod.body.firstChild, {
        x0, x1, height: 260, yFmt: f.int,
        series: list.map(({ s, i }) => {
          const st = styleOf(i);
          return { label: s.name, color: `${st.color}${st.motif ? `; stroke-dasharray: ${DASHARRAY[st.motif]}` : ""}`, cls: "s1", points: s.points.map(([a, v]) => [t(a), v]), fmt: (v) => `${f.int(v)} MW` };
        }),
        readout: prod.readout, ariaLabel: "Production par unité ENTSO-E",
      });
      prod.el.append(h(`<div class="legend">${list.map(({ s, i }) => { const st = styleOf(i); return `<span><i class="sw ln${st.motif ? ` ${st.motif}` : ""}" style="--c: ${st.color}; background: ${st.color}; height: 3px"></i>${f.esc(s.name)} : moy. ${f.int(s.mean)}, min ${f.int(s.min)}, max ${f.int(s.max)} MW</span>`; }).join("")}</div>`));
      return;
    }
    // Cumul : moyennes horaires par unité (pas publiés différents, 15 à 60 min), puis empilement dans l'ordre de
    // sélection. Une heure sans valeur publiée compte 0 pour l'unité concernée.
    prod.note.textContent = "MW, moyennes horaires empilées ; heure sans valeur publiée comptée à 0";
    const H = 3600000;
    const h0 = Math.floor(x0 / H) * H, n = Math.floor((x1 - h0) / H) + 1;
    const hours = Array.from({ length: n }, (_, k) => h0 + k * H);
    const own = list.map(({ s }) => {
      const sum = new Float64Array(n), cnt = new Uint16Array(n);
      for (const [a, v] of s.points) {
        if (v == null) continue;
        const k = Math.floor((t(a) - h0) / H);
        if (k >= 0 && k < n) { sum[k] += v; cnt[k]++; }
      }
      return Array.from(sum, (v, k) => (cnt[k] ? v / cnt[k] : null));
    });
    const tops = [];
    let base = new Float64Array(n);
    for (const vals of own) {
      base = base.map((b, k) => b + (vals[k] ?? 0));
      tops.push(Array.from(base));
    }
    const total = tops[tops.length - 1];
    // Couches dessinées de la plus haute à la plus basse : chacune recouvre le bas de la précédente.
    const layers = list.map(({ s, i }, k) => {
      const st = styleOf(i);
      return { label: s.name, cls: "layer", color: st.color, fill: `color-mix(in oklch, ${st.color} ${Math.round(st.shade * 100)}%, var(--color-paper))`,
        points: hours.map((x, m) => [x, tops[k][m]]), own: own[k], fmt: (v) => `${f.int(v)} MW` };
    }).reverse();
    stopProd = timeChart(prod.body.firstChild, {
      x0: h0, x1: hours[n - 1], height: 300, yFmt: f.int,
      // Total tracé en dernier, au-dessus des couches.
      series: [...layers, { label: "Total", cls: "s1", color: "var(--color-ink)", points: hours.map((x, m) => [x, total[m]]), fmt: (v) => `${f.int(v)} MW` }],
      readout: prod.readout, ariaLabel: "Production cumulée des unités ENTSO-E",
    });
    const mean = total.reduce((a, b) => a + b, 0) / n;
    prod.el.append(h(`<div class="legend"><span><i class="sw" style="background: var(--color-ink); height: 3px"></i>Total : moy. ${f.int(mean)}, max ${f.int(Math.max(...total))} MW</span>${list.map(({ s, i }) => { const st = styleOf(i); return `<span><i class="sw" style="background: color-mix(in oklch, ${st.color} ${Math.round(st.shade * 100)}%, var(--color-paper))"></i>${f.esc(s.name)}</span>`; }).join("")}</div>`));
  }

  function draw() {
    if (!units.length) {
      for (const p of [prod, dur, hist, st]) empty(p.body, "Aucune unité choisie.");
      return;
    }
    const days = EU_PERIODS.find((p) => p[0] === period)[2];
    const fr = freeRange();
    const to = fr?.to ?? new Date(), from = fr?.from ?? new Date(to - days * DAY);
    const fromProd = new Date(to - Math.min(days, 92) * DAY);
    const u = units.join(",");
    // Couleur fixe par position dans la sélection.
    const colorOf = (eic) => color(Math.max(0, units.indexOf(eic)) % COLORS);
    load(prod.body, () => get("units/entsoe", { units: u, from: fromProd.toISOString(), to: to.toISOString() }, signal), (r) => {
      lastProd = r.data.units;
      paintProd();
    }, { signal });

    const durReq = get("units/entsoe/duration", { units: u, from: from.toISOString(), to: to.toISOString() }, signal);
    load(dur.body, () => durReq, (r) => {
      if (!r.data.length) return empty(dur.body, "Aucune mesure pour ces unités sur la période.");
      dur.body.innerHTML = '<div class="pb chart"></div>';
      xyChart(dur.body.firstChild, {
        series: r.data.map((d) => ({ label: d.label, color: colorOf(d.eic), points: d.cum.map(([o, v]) => [o * 100, v * 100]) })),
        xMin: 0, xMax: 100, yMin: 0, yMax: Math.max(100, ...r.data.flatMap((d) => d.cum.map((c) => c[1] * 100))) * 1.03,
        xFmt: (v) => `${f.int(v)} %`, yFmt: (v) => `${f.int(v)} %`, xTitle: "part du temps", yTitle: "facteur de charge",
        refs: [{ y: 100 }], height: 260, readout: dur.readout, ariaLabel: "Monotones du facteur de charge",
        idle: "Survoler pour lire le facteur de charge dépassé pendant cette part du temps.",
      });
      dur.note.textContent = `part du temps où le facteur de charge est dépassé ; capacité : ${r.meta.capacity_source}`;
    }, { signal });
    load(hist.body, () => durReq, (r) => {
      if (!r.data.length) return empty(hist.body, "Aucune mesure pour ces unités sur la période.");
      hist.body.innerHTML = '<div class="pb chart"></div>';
      xyChart(hist.body.firstChild, {
        series: r.data.map((d) => {
          const pts = d.histo.map(([o, v]) => [o * 100, v / 100]);
          return { label: d.label, color: colorOf(d.eic), points: loess ? smooth(pts, 0.1) : pts };
        }),
        xMin: 0, yMin: 0, xFmt: (v) => `${f.int(v)} %`, yFmt: (v) => f.dec1(v * 100), xTitle: "facteur de charge", yTitle: "densité, % par point",
        refs: [{ x: 100 }], height: 260, readout: hist.readout, ariaLabel: "Distribution du facteur de charge",
      });
    }, { signal });
    load(st.body, () => durReq, (r) => {
      if (!r.data.length) return empty(st.body, "Aucune mesure.");
      st.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Unité</th><th class="num">Capacité MW</th><th class="num">Moyenne MW</th><th class="num">Min MW</th><th class="num">Max MW</th><th class="num">FC moyen</th><th class="num">FC min</th><th class="num">FC max</th><th class="num">Énergie GWh</th><th class="num">Mesures</th></tr></thead><tbody>${r.data
        .map((d) => `<tr><td><i class="sw" style="background: ${colorOf(d.eic)}"></i> ${f.esc(d.label)}</td><td class="num">${f.int(d.capacity)}</td><td class="num">${f.int(d.stats.mean_mw)}</td><td class="num">${f.int(d.stats.min_mw)}</td><td class="num">${f.int(d.stats.max_mw)}</td><td class="num">${f.pct(d.stats.mean_cf)} %</td><td class="num">${f.pct(d.stats.min_cf)} %</td><td class="num">${f.pct(d.stats.max_cf)} %</td><td class="num">${f.int(d.stats.energy_gwh)}</td><td class="num">${f.int(d.stats.samples)}</td></tr>`)
        .join("")}</tbody></table></div>`;
    }, { signal });
  }
  draw();
}

// LOESS (régression linéaire locale pondérée tricube), largeur de bande en part des points, comme le panneau
// d'origine (loess.js, bandwidth 0.1).
function smooth(points, bandwidth) {
  const n = points.length;
  const k = Math.max(3, Math.ceil(bandwidth * n));
  return points.map(([x0]) => {
    const near = points.map(([x, y]) => [Math.abs(x - x0), x, y]).sort((a, b) => a[0] - b[0]).slice(0, k);
    const dmax = near.at(-1)[0] || 1;
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [d, x, y] of near) {
      const w = (1 - (d / (dmax * 1.0001)) ** 3) ** 3;
      sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
    }
    const den = sw * sxx - sx * sx;
    const b = den ? (sw * sxy - sx * sy) / den : 0;
    const a = (sy - b * sx) / (sw || 1);
    return [x0, Math.max(0, a + b * x0)];
  });
}
