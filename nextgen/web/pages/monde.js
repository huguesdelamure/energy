// Monde (Ember) : mosaïque production x intensité CO2, facteurs d'émission, cascade des variations.
import { get } from "../lib/api.js";
import * as f from "../lib/fmt.js";
import { mosaic } from "../lib/mosaic.js";
import { choice, h, load, panel, query, setQuery } from "../lib/ui.js";
import { waterfall } from "../lib/waterfall.js";

const REGIONS = [
  ["worlds_countries", "Monde, par pays"], ["Africa", "Afrique"], ["Asia", "Asie"], ["Europe", "Europe"],
  ["Latin America and Caribbean", "Amérique latine et Caraïbes"], ["Middle East", "Moyen-Orient"],
  ["North America", "Amérique du Nord"], ["Oceania", "Océanie"], ["EU", "Union européenne"], ["OECD", "OCDE"],
  ["G20", "G20"], ["G7", "G7"], ["worlds_regions", "Monde, par région (avec doublons)"],
];
const FACTORS = [
  ["Oberschelp2019_Jordaans2022_UNECE2022_IPCC2014_Ember", "Oberschelp 2019, Jordaan 2022, UNECE 2022, GIEC 2014, Ember"],
  ["UNECE2022_IPCC2014_Ember", "UNECE 2022, GIEC 2014, Ember"],
  ["IPCC2014_Ember", "GIEC 2014, Ember"],
];
const PERIODS = [["year", "annuel"], ["month", "mensuel"]];
// Régions des continents : couleur par région (5 teintes validées tous couples), Océanie et Moyen-Orient en neutre
// plein et hachuré (encodage composite).
const REGION_CLS = {
  Africa: "rg-africa", Asia: "rg-asia", "Latin America and Caribbean": "rg-latam", Europe: "rg-europe",
  "North America": "rg-na", Oceania: "rg-oceania", "Middle East": "rg-me",
};
const REGION_FR = Object.fromEntries(REGIONS);
const FUEL_FR = {
  Coal: "Charbon", Gas: "Gaz", "Other fossil": "Autres fossiles", Nuclear: "Nucléaire", Hydro: "Hydraulique",
  Wind: "Éolien", Solar: "Solaire", Bioenergy: "Bioénergies", "Other renewables": "Autres renouvelables",
  Exchange: "Échanges", Demand: "Demande", Fossil: "Fossiles", Clean: "Bas carbone",
};

const sel = (label, options, current) =>
  h(`<label class="ctl"><span>${f.esc(label)}</span><select class="ctl-select">${options
    .map(([v, l]) => `<option value="${f.esc(v)}"${String(v) === String(current) ? " selected" : ""}>${f.esc(l)}</option>`)
    .join("")}</select></label>`);

export async function render(app, { signal }) {
  document.title = "Monde, électricité et CO2, energy";
  const q = query();
  const st = {
    period: PERIODS.some((p) => p[0] === q.periode) ? q.periode : "year",
    region: REGIONS.some((r) => r[0] === q.region) ? q.region : "worlds_countries",
    time: q.date || "",
    factors: FACTORS.some((x) => x[0] === q.facteurs) ? q.facteurs : FACTORS[0][0],
    skip: 0, side: "bas",
    // Cascade
    wPeriod: PERIODS.some((p) => p[0] === q.cpas) ? q.cpas : "month",
    area: q.zone || "Europe", from1: q.de || "", from2: q.a || "", duration: q.duree || "",
    category: q.cat === "gen_agg" ? "gen_agg" : "gen",
  };

  const head = h('<div class="title"><h1>Monde</h1><p>Production d’électricité et intensité carbone par pays, données Ember.</p></div>');
  const mo = panel({ title: "Production et intensité carbone", note: "aire d’une barre = émissions" });
  const ctlM = h('<div class="ctls"></div>');
  const skipCtl = h(`<div class="ctls skip"><label class="ctl"><span>Masquer les</span><input class="ctl-range" type="range" min="0" max="0" value="0" aria-label="Nombre de pays masqués"></label><span class="skipn">0</span></div>`);
  mo.el.insertBefore(ctlM, mo.readout);
  mo.el.insertBefore(skipCtl, mo.readout);
  const legend = h('<div class="legend mos-leg"></div>');
  mo.el.append(legend);
  const fa = panel({ title: "Facteurs d’émission", note: "gCO2e/kWh", readout: false });
  const wf = panel({ title: "Variation de la production, des échanges et de la demande", note: "" });
  const ctlW = h('<div class="ctls"></div>');
  wf.el.insertBefore(ctlW, wf.readout);
  const grid = h('<div class="grid one pg-monde"></div>');
  grid.append(mo.el, wf.el, fa.el);
  app.append(head, grid);

  // ----- Mosaïque -----
  let rows = [];
  let stopMo = null;
  const sideChoice = choice("Émetteurs masqués", [["bas", "plus faibles"], ["haut", "plus forts"]], st.side, (v) => { st.side = v; drawMosaic(); });
  skipCtl.append(sideChoice);
  const range = skipCtl.querySelector("input");
  range.addEventListener("input", () => { st.skip = +range.value; drawMosaic(); });

  async function controlsMosaic() {
    const dates = await get("world/dates", { period: st.period, region: st.region }, signal);
    if (!dates.data.some((d) => d.value === st.time)) st.time = dates.data[0]?.value ?? "";
    ctlM.replaceChildren(
      sel("Pas", PERIODS, st.period), sel("Zone", REGIONS, st.region),
      sel("Date", dates.data.map((d) => [d.value, d.label]), st.time), sel("Facteurs d’émission", FACTORS, st.factors),
    );
    const [p, r, t, fc] = ctlM.querySelectorAll("select");
    p.onchange = () => { st.period = p.value; setQuery({ periode: st.period }); refreshMosaic(); };
    r.onchange = () => { st.region = r.value; setQuery({ region: st.region }); refreshMosaic(); };
    t.onchange = () => { st.time = t.value; setQuery({ date: st.time }); loadMosaic(); };
    fc.onchange = () => { st.factors = fc.value; setQuery({ facteurs: st.factors }); loadMosaic(); loadFactors(); };
  }

  function loadMosaic() {
    if (!st.time) { mo.body.innerHTML = '<div class="state-msg"><b>Aucune date disponible pour cette zone.</b></div>'; return; }
    return load(mo.body, () => get("world/mosaic", { period: st.period, region: st.region, time: st.time, factors: st.factors }, signal), (r) => {
      rows = r.data.map(([production, intensity, name, region]) => ({ production, intensity, name, region }))
        .filter((x) => x.production > 0 && x.intensity != null);
      st.skip = 0;
      range.max = Math.max(0, rows.length - 1);
      range.value = 0;
      drawMosaic();
    });
  }

  function drawMosaic() {
    stopMo?.();
    // Comme Grafana : on retire les N plus faibles (ou plus forts) émetteurs, l'ordre d'affichage est conservé.
    const byCo2 = rows.map((x, i) => [x.production * x.intensity, i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const drop = new Set(st.side === "bas" ? byCo2.slice(0, st.skip) : byCo2.slice(byCo2.length - st.skip));
    const kept = rows.filter((_, i) => !drop.has(i));
    skipCtl.querySelector(".skipn").textContent = `${st.skip} pays sur ${rows.length}`;
    const multi = new Set(rows.map((x) => x.region)).size > 1;
    const items = kept.map((x, i) => ({
      name: x.name, group: REGION_FR[x.region] ?? x.region, production: x.production, intensity: x.intensity,
      // Une seule région : alternance de deux tons pour séparer les barres voisines.
      cls: multi ? REGION_CLS[x.region] ?? "rg-other" : i % 2 ? "rg-alt" : "rg-one",
    }));
    const prod = kept.reduce((s, x) => s + x.production, 0);
    const co2 = kept.reduce((s, x) => s + (x.production * x.intensity) / 1000, 0);
    mo.note.textContent = `${kept.length} pays, ${f.int(prod)} TWh, ${f.int(co2)} Mt CO2e, ${f.int(prod ? (co2 * 1000) / prod : null)} gCO2e/kWh en moyenne`;
    if (multi) {
      const sums = {};
      for (const x of kept) {
        const s = (sums[x.region] ??= { p: 0, e: 0 });
        s.p += x.production; s.e += (x.production * x.intensity) / 1000;
      }
      legend.innerHTML = Object.keys(REGION_CLS).filter((k) => sums[k])
        .map((k) => `<span><i class="sw mos-sw ${REGION_CLS[k]}"></i>${f.esc(REGION_FR[k])} ${f.int(sums[k].p)} TWh, ${f.int(sums[k].e)} Mt</span>`)
        .join("");
    } else legend.innerHTML = "";
    stopMo = mosaic(mo.body, items, {
      height: 380, readout: mo.readout, ariaLabel: "Mosaïque production et intensité carbone",
      idle: "Survoler une barre : production, intensité et émissions du pays. Pays triés par intensité croissante.",
    });
  }

  async function refreshMosaic() {
    await controlsMosaic();
    loadMosaic();
  }

  function loadFactors() {
    load(fa.body, () => get("world/factors", { factors: st.factors }, signal), (r) => {
      fa.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Filière</th><th>Pays</th><th class="num">Facteur</th><th>Référence</th></tr></thead><tbody>${r.data
        .map((x) => `<tr><td>${f.esc(FUEL_FR[x.source] ?? x.source)}</td><td>${x.country === "all" ? "tous" : f.esc(x.country)}</td><td class="num">${x.factor == null ? "–" : f.int(x.factor)}</td><td>${f.esc(x.reference ?? "")}</td></tr>`)
        .join("")}</tbody></table></div>${r.data.every((x) => x.factor == null) ? '<p class="fa-note">Pas de facteur fixe : cette configuration reprend l’intensité publiée par Ember pour chaque pays.</p>' : ""}`;
    }, { rows: 4 });
  }

  // ----- Cascade -----
  let areas = null;
  let stopWf = null;
  async function controlsWaterfall() {
    areas ??= (await get("world/areas", {}, signal)).data;
    if (!areas.includes(st.area)) st.area = "Europe";
    const f1 = (await get("world/from", { area: st.area, period: st.wPeriod }, signal)).data;
    if (!f1.some((d) => d.value === st.from1)) st.from1 = f1[Math.min(f1.length - 1, st.wPeriod === "year" ? 2 : 24)]?.value ?? "";
    const f2 = st.from1 ? (await get("world/from", { area: st.area, period: st.wPeriod, from1: st.from1 }, signal)).data : [];
    if (!f2.some((d) => d.value === st.from2)) st.from2 = f2.find((d) => d.value.slice(0, 4) === String(+st.from1.slice(0, 4) + 1) && d.value.slice(5) === st.from1.slice(5))?.value ?? f2.at(-1)?.value ?? "";
    const du = st.from1 && st.from2 ? (await get("world/durations", { area: st.area, period: st.wPeriod, from1: st.from1, from2: st.from2 }, signal)).data : [];
    if (!du.some((d) => d.value === st.duration)) st.duration = du.at(-1)?.value ?? "";
    ctlW.replaceChildren(
      sel("Pas", PERIODS, st.wPeriod), sel("Zone", areas.map((a) => [a, a]), st.area),
      sel("Période 1 depuis", f1.map((d) => [d.value, d.label]), st.from1), sel("Période 2 depuis", f2.map((d) => [d.value, d.label]), st.from2),
      sel("Durée", du.map((d) => [d.value, d.label.replace(/years?/, "an").replace(/months?/, "mois")]), st.duration),
      sel("Catégories", [["gen", "par filière"], ["gen_agg", "bas carbone et fossiles"]], st.category),
    );
    const [p, a, d1, d2, du2, c] = ctlW.querySelectorAll("select");
    const sync = () => setQuery({ cpas: st.wPeriod, zone: st.area, de: st.from1, a: st.from2, duree: st.duration, cat: st.category });
    p.onchange = () => { st.wPeriod = p.value; st.from1 = st.from2 = st.duration = ""; refreshWaterfall().then(sync); };
    a.onchange = () => { st.area = a.value; refreshWaterfall().then(sync); };
    d1.onchange = () => { st.from1 = d1.value; st.from2 = st.duration = ""; refreshWaterfall().then(sync); };
    d2.onchange = () => { st.from2 = d2.value; refreshWaterfall().then(sync); };
    du2.onchange = () => { st.duration = du2.value; sync(); loadWaterfall(); };
    c.onchange = () => { st.category = c.value; sync(); loadWaterfall(); };
  }

  function loadWaterfall() {
    stopWf?.();
    if (!st.from1 || !st.from2 || !st.duration) { wf.body.innerHTML = '<div class="state-msg"><b>Périodes non comparables pour cette zone.</b></div>'; return; }
    load(wf.body, () => get("world/waterfall", { category: st.category, area: st.area, period: st.wPeriod, from1: st.from1, from2: st.from2, duration: st.duration }, signal), (r) => {
      wf.note.textContent = `${st.area}, TWh, période 2 moins période 1`;
      // Conventions Ember : Exchange > 0 = plus d'import net ; Demand porte -Δdemande, affichée avec son vrai signe.
      const steps = r.data.map((x) => ({
        label: FUEL_FR[x.label] ?? x.label,
        delta: x.delta,
        shown: x.label === "Demand" ? -x.delta : x.delta,
        note: x.label === "Exchange" ? (x.delta <= 0 ? "plus d’export" : "plus d’import") : x.label === "Demand" ? (x.delta > 0 ? "moins de demande" : "plus de demande") : "",
      }));
      stopWf = waterfall(wf.body, steps, {
        height: 320, readout: wf.readout, ariaLabel: "Cascade des variations",
        idle: "La production qui monte et les imports s’équilibrent avec la demande : la cascade revient à zéro.",
      });
    });
  }

  async function refreshWaterfall() {
    await controlsWaterfall();
    loadWaterfall();
  }

  refreshMosaic();
  loadFactors();
  refreshWaterfall();
}
