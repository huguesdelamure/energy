// Échanges : carte des flux entre zones, solde net par zone, statistiques. Couvre le dashboard Grafana
// « Interconnect physical flow and commercial exchange » (mêmes variables : pas, type de flux, type de zone, solde).
import { get, t } from "../lib/api.js";
import { svgEl, timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { europe, point } from "../lib/geo.js";
import { choice, freeRange, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;
const AREAS = [["bzn", "zones de prix"], ["cty", "pays"], ["cta", "zones de réglage"]];
const FLOWS = [["physical", "physiques"], ["commercial", "commerciaux"], ["commercial_day_ahead", "commerciaux J−1"]];
const BUCKETS = [["15m", "15 min", 0.25], ["1h", "1 h", 1], ["6h", "6 h", 6], ["12h", "12 h", 12], ["24h", "24 h", 24],
  ["1 week", "semaine", 168], ["1 month", "mois", 730.5], ["1 year", "année", 8766]];
// Au-delà d'un an, seuls les pas d'un jour ou plus sont possibles : l'API lit alors l'agrégat journalier des flux.
const SINCE_2015 = Math.ceil((Date.now() - Date.parse("2015-01-01T00:00:00+01:00")) / 86400000);
const PERIODS = [["2j", "2 j", 2], ["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365], ["tout", "depuis 2015", SINCE_2015]];
const MAX_GRAPH = 800; // pas au plus pour la carte (borne de l'API)
const SLOTS = 6;
const DEFAULTS = {
  bzn: ["FR", "DE_LU", "ES", "IT-NORTH", "CH", "NO2"], cty: ["FR", "DE", "ES", "IT", "CH", "GB"],
  cta: ["FR", "DE_TENNET", "ES", "IT", "CH", "GB"],
};
const mw = (v) => (v == null ? "–" : f.int(Math.round(v) || 0)); // pas de « -0 »
// Dernier pas « complet » : au moins 80 % du maximum de séries publiées sur un pas. Les derniers pas sont souvent
// partiels (publication en cours), ils fausseraient la carte et le dernier solde.
function lastComplete(counts) {
  const max = Math.max(0, ...counts);
  const i = counts.findLastIndex((c) => c >= 0.8 * max);
  return i < 0 ? counts.length - 1 : i;
}

// Minuit de Paris du jour contenant ms, quel que soit le fuseau du navigateur.
const dayStart = (ms) => new Date(f.parisMidnight(ms));

// Plage libre (?du=&au=) : carte, solde et statistiques ; le pas s'adapte à sa durée.
export const FREE_RANGE = true;

export async function render(app, { signal }) {
  document.title = "Échanges entre zones, energy";
  const q = query();
  let area = AREAS.some(([a]) => a === q.zones_type) ? q.zones_type : "bzn";
  let flow = FLOWS.some(([a]) => a === q.flux) ? q.flux : "physical";
  let period = PERIODS.some(([p]) => p === q.periode) ? q.periode : "7j";
  let bucket = BUCKETS.some(([b]) => b === q.pas) ? q.pas : "1h";
  let netFlow = q.solde === "1";
  let slots = (q.zones ? q.zones.split(",") : DEFAULTS[area]).concat(Array(SLOTS).fill("")).slice(0, SLOTS);

  const head = h('<div class="title"><h1>Échanges</h1><p>Flux entre zones européennes, données ENTSO-E, MW, heure de Paris.</p></div>');
  const tools = h('<div class="xtools"></div>');
  const kpiSlot = h("<div></div>");
  const mapP = panel({ title: "Carte des flux", note: "" });
  const netP = panel({ title: "Solde net par zone", note: "positif : export net ; négatif : import net" });
  const statP = panel({ title: "Statistiques du solde net", note: "", readout: false });
  const picker = h(`<div class="zpick">${slots
    .map((_, k) => `<label class="zslot"><i class="sw" style="background: var(--cat-${k + 1})"></i><select class="ctl-select" data-k="${k}" aria-label="Zone ${k + 1}"></select></label>`)
    .join("")}</div>`);
  netP.el.insertBefore(picker, netP.readout);

  // Pas adapté à la période : on garde le pas choisi s'il donne au plus 800 pas, sinon le plus fin qui convient.
  const hoursOf = () => (freeRange()?.days ?? PERIODS.find(([p]) => p === period)[2]) * 24;
  const fit = () => {
    const ok = BUCKETS.filter(([, , hb]) => hoursOf() / hb <= MAX_GRAPH);
    if (!ok.some(([b]) => b === bucket)) bucket = ok[0][0];
  };
  fit();
  const bucketChoice = () => choice("Pas", BUCKETS.map(([v, l]) => [v, l]), bucket, (v) => { bucket = v; setQuery({ pas: v }); draw(); });
  let bucketEl = bucketChoice();
  const syncBuckets = () => {
    bucketEl.querySelectorAll("button").forEach((b) => {
      const hb = BUCKETS.find(([v]) => v === b.dataset.v)[2];
      b.disabled = hoursOf() / hb > MAX_GRAPH;
      b.title = b.disabled ? "trop de pas pour la période" : "";
      b.setAttribute("aria-pressed", b.dataset.v === bucket);
    });
  };
  tools.append(
    choice("Zones", AREAS, area, (v) => {
      area = v; slots = DEFAULTS[v].slice(); setQuery({ zones_type: v, zones: null }); fillPicker(); draw();
    }),
    choice("Flux", FLOWS, flow, (v) => { flow = v; setQuery({ flux: v }); draw(); }),
    choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); fit(); syncBuckets(); draw(); }),
    bucketEl,
    choice("Arcs", [["0", "deux sens"], ["1", "solde par frontière"]], netFlow ? "1" : "0", (v) => { netFlow = v === "1"; setQuery({ solde: netFlow ? "1" : null }); draw(); }),
  );
  syncBuckets();

  const grid = h('<div class="grid one"></div>');
  grid.append(mapP.el, netP.el, statP.el);
  app.append(head, tools, kpiSlot, grid);

  let zoneList = [];
  function fillPicker() {
    picker.querySelectorAll("select").forEach((sel) => {
      const k = +sel.dataset.k;
      sel.innerHTML = `<option value="">aucune</option>${zoneList.map((c) => `<option${c === slots[k] ? " selected" : ""}>${f.esc(c)}</option>`).join("")}`;
    });
  }
  picker.addEventListener("change", (e) => {
    slots[+e.target.dataset.k] = e.target.value;
    setQuery({ zones: slots.join(",").replace(/,+$/, "") });
    if (netData) { renderNet(); renderKpis(); }
  });

  let netData = null, stopNet = null, mapIdx = null, playing = null;
  signal?.addEventListener("abort", () => clearInterval(playing));

  function draw() {
    stopNet?.();
    clearInterval(playing);
    playing = null;
    netData = null;
    mapIdx = null;
    const days = PERIODS.find(([p]) => p === period)[2];
    const fr = freeRange();
    const to = fr?.to ?? dayStart(Date.now() + DAY);
    const from = fr?.from ?? dayStart(to - days * DAY);
    const params = { area, flow, bucket, from: from.toISOString(), to: to.toISOString() };
    const label = `${FLOWS.find(([v]) => v === flow)[1]}, pas ${BUCKETS.find(([v]) => v === bucket)[1]}`;
    mapP.note.textContent = `flux ${label}${netFlow ? ", solde par frontière" : ""}`;
    statP.note.textContent = `sur la période, flux ${label}`;
    const netReq = get("flows/net", params, signal);
    load(netP.body, () => netReq, (r) => {
      netData = { times: r.data.times.map(t), zones: r.data.zones };
      zoneList = Object.keys(netData.zones).sort();
      fillPicker();
      renderNet();
      renderStats();
      renderKpis();
    }, { rows: 0 });
    load(statP.body, () => netReq, () => {}, { rows: 6 });
    load(mapP.body, () => get("flows/graph", { ...params, net: netFlow ? "true" : "false" }, signal), renderMap);
  }

  function renderKpis() {
    const z = slots.find((s) => s && netData.zones[s]);
    if (!z) { kpiSlot.replaceChildren(); return; }
    const vs = netData.zones[z].map((v, i) => [netData.times[i], v]).filter(([, v]) => v != null);
    if (!vs.length) { kpiSlot.replaceChildren(); return; }
    const mean = vs.reduce((s, [, v]) => s + v, 0) / vs.length;
    const max = vs.reduce((a, b) => (b[1] > a[1] ? b : a)), min = vs.reduce((a, b) => (b[1] < a[1] ? b : a));
    const counts = netData.times.map((_, i) => Object.values(netData.zones).filter((v) => v[i] != null).length);
    const li = lastComplete(counts);
    const last = [netData.times[li], netData.zones[z][li]];
    if (last[1] == null) { kpiSlot.replaceChildren(); return; }
    kpiSlot.replaceChildren(kpis([
      { label: `Solde ${z}, dernier pas complet`, value: f.gw(last[1]), unit: "GW", sub: `${f.dateTime(last[0])}, ${last[1] >= 0 ? "export" : "import"}` },
      { label: "Solde moyen", value: f.gw(mean), unit: "GW", sub: mean >= 0 ? "exportateur sur la période" : "importateur sur la période", hot: mean < 0 },
      { label: "Export maximal", value: f.gw(max[1]), unit: "GW", sub: f.dateTime(max[0]) },
      { label: "Import maximal", value: f.gw(-min[1]), unit: "GW", sub: f.dateTime(min[0]) },
    ]));
  }

  function renderNet() {
    stopNet?.();
    const zs = slots.map((z, k) => [z, k]).filter(([z]) => z && netData.zones[z]);
    if (!zs.length || !netData.times.length) { netP.body.innerHTML = '<div class="state-msg"><b>Aucun flux publié pour ces réglages.</b></div>'; return; }
    const series = zs.map(([z, k]) => ({
      label: z, color: `var(--cat-${k + 1})`, cls: "s1", fmt: (v) => `${mw(v)} MW`,
      points: netData.zones[z].map((v, i) => [netData.times[i], v]),
    }));
    const vals = series.flatMap((s) => s.points.map((p) => p[1])).filter((v) => v != null);
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const pad = (hi - lo) * 0.05 || 100;
    stopNet = timeChart(netP.body, {
      x0: netData.times[0], x1: netData.times.at(-1), yMin: lo - pad, yMax: hi + pad, height: 280,
      yFmt: (v) => f.gw(v), series, refs: [{ v: 0 }], panel: netP, readout: netP.readout, tFmt: f.dateTime,
      idle: "Survoler pour lire le solde de chaque zone ; axe en GW.", ariaLabel: "Solde net par zone",
    });
  }

  // Statistiques par zone (moyenne, min, max, étendue), comme le tableau « Stats » de Grafana.
  function renderStats() {
    const rows = Object.entries(netData.zones).map(([z, vs]) => {
      const v = vs.filter((x) => x != null);
      if (!v.length) return null;
      const mean = v.reduce((s, x) => s + x, 0) / v.length;
      return { z, mean, min: Math.min(...v), max: Math.max(...v), n: v.length };
    }).filter(Boolean).sort((a, b) => b.mean - a.mean);
    if (!rows.length) { statP.body.innerHTML = '<div class="state-msg"><b>Aucun flux publié pour ces réglages.</b></div>'; return; }
    const lo = Math.min(0, ...rows.map((r) => r.min)), hi = Math.max(0, ...rows.map((r) => r.max));
    const sx = (v) => (100 * (v - lo)) / (hi - lo || 1);
    statP.body.innerHTML = `<div class="tbl-wrap"><table class="tbl ptbl"><thead><tr><th>Zone</th><th class="num">Moyenne</th><th class="rng">Min, moyenne, max <span>${f.gw(lo)} à ${f.gw(hi)} GW</span></th><th class="num">Min</th><th class="num">Max</th><th class="num">Étendue</th><th class="num">Pas</th></tr></thead><tbody>${rows
      .map((r) => `<tr${slots.includes(r.z) ? ' class="sel"' : ""}><td>${f.esc(r.z)}</td><td class="num">${mw(r.mean)}</td>
        <td class="rng"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><line class="z" x1="${sx(0)}" x2="${sx(0)}" y1="0" y2="10"/><line class="r" x1="${sx(r.min)}" x2="${sx(r.max)}" y1="5" y2="5"/><line class="m" x1="${sx(r.mean)}" x2="${sx(r.mean)}" y1="1" y2="9"/></svg></td>
        <td class="num">${mw(r.min)}</td><td class="num">${mw(r.max)}</td><td class="num">${mw(r.max - r.min)}</td><td class="num">${f.int(r.n)}</td></tr>`)
      .join("")}</tbody></table></div><p class="tnote">MW ; positif : export net, négatif : import net. Une zone n’est équilibrée que si toutes ses frontières sont publiées.</p>`;
  }

  async function renderMap(r) {
    const base = await europe();
    const times = r.data.times.map(t);
    if (!times.length) { mapP.body.innerHTML = '<div class="state-msg"><b>Aucun flux publié pour ces réglages.</b></div>'; return; }
    // Arêtes regroupées par pas ; largeur proportionnelle au flux (racine, bornée au 99e centile de la période).
    const byStep = times.map(() => []);
    for (const [i, a, b, v] of r.data.edges) byStep[i].push([a, b, v]);
    const all = r.data.edges.map((e) => e[3]).sort((x, y) => x - y);
    const vmax = all[Math.floor(all.length * 0.99)] || 1;
    const width = (v) => 0.8 + 7 * Math.sqrt(Math.min(1, v / vmax));
    const nodes = r.data.nodes.filter((c) => point(c));
    const missing = r.data.nodes.filter((c) => !point(c));
    if (mapIdx == null) mapIdx = lastComplete(byStep.map((e) => e.length));

    const svg = svgEl("svg", { viewBox: "60 130 760 677", class: "emap fmap", role: "img", "aria-label": "Carte des flux entre zones" });
    const defs = svgEl("defs");
    const marker = svgEl("marker", { id: "fl-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 4, markerHeight: 4, orient: "auto-start-reverse" });
    marker.append(svgEl("path", { d: "M0,0L10,5L0,10Z", class: "fl-head" }));
    defs.append(marker);
    svg.append(defs);
    for (const d of Object.values(base.countries)) svg.append(svgEl("path", { d, class: "cbg" }));
    const edgeG = svgEl("g", { class: "fl-edges" });
    const nodeG = svgEl("g", { class: "fl-nodes" });
    const labelG = svgEl("g", { class: "zl" });
    svg.append(edgeG, nodeG, labelG);
    const circles = {};
    for (const c of nodes) {
      const [x, y] = point(c);
      circles[c] = svgEl("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: 7, class: "fl-node", "data-z": c });
      nodeG.append(circles[c]);
      const tx = svgEl("text", { x: x.toFixed(1), y: (y - 10).toFixed(1) });
      tx.textContent = c;
      labelG.append(tx);
    }

    const range = h(`<input type="range" class="trange" min="0" max="${times.length - 1}" value="${mapIdx}" aria-label="Pas affiché">`);
    const play = h('<button type="button" class="btn">Lecture</button>');
    const when = h('<span class="when"></span>');
    const ctl = h('<div class="mapctl"></div>');
    ctl.append(play, range, when);
    const legend = '<span class="fl-leg"><i class="exp"></i>export net <i class="imp"></i>import net ; flèche dans le sens du flux, épaisseur selon les MW</span>';

    const paint = () => {
      const i = mapIdx;
      when.textContent = f.dateTime(times[i]);
      range.value = i;
      edgeG.replaceChildren();
      const bal = {};
      for (const [a, b, v] of byStep[i]) {
        bal[a] = (bal[a] ?? 0) + v;
        bal[b] = (bal[b] ?? 0) - v;
        const p = point(a), q2 = point(b);
        if (!p || !q2) continue;
        // Arc courbé vers la droite du sens a -> b : les deux sens d'une frontière ne se superposent pas.
        const [x1, y1] = p, [x2, y2] = q2;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2, dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
        const k = Math.min(18, len * 0.18);
        const cx = mx - (dy / len) * k, cy = my + (dx / len) * k;
        // On raccourcit l'arc pour que la flèche s'arrête au bord du disque.
        const ex = x2 - (dx / len) * 8, ey = y2 - (dy / len) * 8, sx2 = x1 + (dx / len) * 8, sy2 = y1 + (dy / len) * 8;
        edgeG.append(svgEl("path", {
          d: `M${sx2.toFixed(1)},${sy2.toFixed(1)}Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`,
          class: "fl-edge", "stroke-width": width(v).toFixed(2), "marker-end": "url(#fl-arrow)", "data-e": `${a}>${b}>${v}`,
        }));
      }
      const bmax = Math.max(1, ...Object.values(bal).map(Math.abs));
      for (const [c, el] of Object.entries(circles)) {
        const v = bal[c];
        if (v == null) { el.style.fill = "var(--color-paper-3)"; continue; }
        const k = Math.round(25 + 75 * Math.min(1, Math.abs(v) / bmax));
        el.style.fill = `color-mix(in oklch, ${v >= 0 ? "var(--heat-hi)" : "var(--heat-neg)"} ${k}%, var(--heat-mid))`;
        el.dataset.v = v;
      }
    };
    range.addEventListener("input", () => { mapIdx = +range.value; paint(); });
    play.addEventListener("click", () => {
      if (playing) { clearInterval(playing); playing = null; play.textContent = "Lecture"; return; }
      play.textContent = "Pause";
      playing = setInterval(() => { mapIdx = (mapIdx + 1) % times.length; paint(); }, 300);
    });
    svg.addEventListener("pointermove", (e) => {
      const el = e.target;
      if (el.dataset?.e) {
        const [a, b, v] = el.dataset.e.split(">");
        mapP.readout.innerHTML = `<b>${f.esc(a)} vers ${f.esc(b)}</b> ${mw(+v)} MW, ${f.dateTime(times[mapIdx])}`;
      } else if (el.dataset?.z) {
        const v = el.dataset.v;
        mapP.readout.innerHTML = `<b>${f.esc(el.dataset.z)}</b> ${v == null ? "aucune frontière publiée" : `solde ${mw(+v)} MW (${+v >= 0 ? "export" : "import"})`}, ${f.dateTime(times[mapIdx])}`;
      }
    });
    svg.addEventListener("pointerleave", () => { mapP.readout.innerHTML = legend; });
    mapP.readout.innerHTML = legend;
    const note = missing.length ? h(`<p class="tnote">Sans position sur la carte : ${missing.map(f.esc).join(", ")}.</p>`) : "";
    mapP.body.replaceChildren(svg, ctl, ...(note ? [note] : []));
    paint();
  }

  draw();
}
