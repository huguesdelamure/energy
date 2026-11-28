// Vue « Corrélations » (Grafana : Correlatograms of production types and demand by zone) : coefficients de Pearson
// entre séries zone x filière (et consommation), un corrélogramme par largeur d'intervalle.
import { get } from "../../lib/api.js";
import * as f from "../../lib/fmt.js";
import { choice, h, load, panel, query, setQuery } from "../../lib/ui.js";
import { csv, metricLabel, multiPick, PTYPES, range, toolbar } from "./common.js";

const AREAS = [["cty", "pays"], ["bzn", "zones de prix"], ["cta", "zones de réglage"]];
const BUCKETS = [["1 hour", "1 heure"], ["1 day", "1 jour"], ["1 week", "1 semaine"], ["1 month", "1 mois"], ["1 year", "1 an"]];
const PERIODS = [["30j", "30 j", 30], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365]];
const TYPES = [...PTYPES.filter(([v]) => v !== "other"), ["total", "consommation"]];

// Qualificatif d'Evans (1996), comme l'infobulle du dashboard d'origine.
function evans(v) {
  const a = Math.abs(v);
  const d = a === 0 ? "aucune" : a < 0.2 ? "très faible" : a < 0.4 ? "faible" : a < 0.6 ? "modérée" : a < 0.8 ? "forte" : a < 1 ? "très forte" : "parfaite";
  return `corrélation ${d}${a === 0 ? "" : v > 0 ? " positive" : " négative"}`;
}

// Divergent : rouge (négatif) et bleu (positif) autour du gris neutre. --heat-neg (cyan) est trop proche de
// --heat-hi (bleu) pour distinguer le signe : on prend --cat-2 pour le pôle négatif.
const NEG = "var(--cat-2)", POS = "var(--heat-hi)";
const cellColor = (v) => {
  const k = Math.round(Math.min(1, Math.abs(v)) * 100);
  return `color-mix(in oklch, ${v < 0 ? NEG : POS} ${k}%, var(--heat-mid))`;
};

export function render(root, { signal }) {
  const q = query();
  let area = AREAS.some(([v]) => v === q.aire) ? q.aire : "cty";
  let zs = csv(q.zones, ["DE", "ES", "FR", "BE"]);
  let ts = csv(q.filieres, ["solar", "wind_onshore", "total"]);
  let bs = csv(q.intervalles, ["1 hour", "1 day", "1 week", "1 month"]);
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "1a";

  const cfg = panel({ title: "Corrélogrammes", note: "coefficient de Pearson entre séries", readout: false });
  const zoneSlot = h("<span></span>");
  const pickT = multiPick("Séries", TYPES, ts, (v) => { ts = v; setQuery({ filieres: v.join(",") }); draw(); }, { min: 1, max: 8 });
  const pickB = multiPick("Intervalles", BUCKETS, bs, (v) => { bs = v; setQuery({ intervalles: v.join(",") }); draw(); }, { min: 1 });
  cfg.tools.append(toolbar(
    choice("Type de zone", AREAS, area, (v) => { area = v; zs = []; setQuery({ aire: v, zones: null }); loadZones(); }),
    zoneSlot, pickT, pickB,
    choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); }),
  ));
  cfg.body.innerHTML = `<div class="legend"><span class="heatleg"><span>−1</span><i style="background: linear-gradient(90deg, ${NEG}, var(--heat-mid), ${POS})"></i><span>+1</span></span><span>−1 : opposition parfaite, 0 : aucun lien linéaire, +1 : variation conjointe</span></div>`;
  const out = h('<div class="grid even corrgrid"></div>');
  const grid = h('<div class="grid one"></div>');
  grid.append(cfg.el);
  root.append(grid, out);

  function loadZones() {
    get("europe/zones", { area_type: area }, signal).then((r) => {
      if (!zs.length) zs = r.data.slice(0, 4);
      zs = zs.filter((z) => r.data.includes(z));
      const pick = multiPick("Zones", r.data.map((z) => [z, z]), zs, (v) => { zs = v; setQuery({ zones: v.join(",") }); draw(); }, { min: 1, max: 12 });
      zoneSlot.replaceChildren(pick);
      draw();
    });
  }

  function draw() {
    const { from, to } = range(PERIODS.find((x) => x[0] === period)[2], { toMidnight: true });
    const order = BUCKETS.filter(([v]) => bs.includes(v));
    const panels = order.map(([v, l]) => {
      const p = panel({ title: `Intervalle de ${l}`, note: "" });
      return [v, p];
    });
    out.replaceChildren(...panels.map(([, p]) => p.el));
    const req = get("europe/correlation", { area_type: area, zones: zs.join(","), types: ts.join(","), buckets: bs.join(","), from, to }, signal);
    for (const [b, p] of panels) {
      load(p.body, () => req, (r) => {
        const rows = r.data.buckets[b] ?? [];
        const names = [...new Set(rows.flatMap(([a, c]) => [a, c]))].sort();
        if (!names.length) { p.body.innerHTML = '<div class="state-msg"><b>Pas assez de données communes pour corréler ces séries.</b></div>'; return; }
        const val = new Map();
        for (const [a, c, v] of rows) { val.set(`${a}|${c}`, v); val.set(`${c}|${a}`, v); }
        p.body.innerHTML = `<div class="tbl-wrap"><table class="corr"><thead><tr><th></th>${names.map((n) => `<th><span>${f.esc(metricLabel(n))}</span></th>`).join("")}</tr></thead><tbody>${names
          .map((a) => `<tr><th>${f.esc(metricLabel(a))}</th>${names
            .map((c) => {
              if (a === c) return '<td class="diag">–</td>';
              const v = val.get(`${a}|${c}`);
              if (v == null) return "<td>·</td>";
              return `<td style="background: ${cellColor(v)}" data-v="${v}" data-a="${f.esc(metricLabel(a))}" data-c="${f.esc(metricLabel(c))}">${v.toFixed(2).replace(".", ",")}</td>`;
            })
            .join("")}</tr>`)
          .join("")}</tbody></table></div>`;
        p.readout.innerHTML = "Survoler une case pour la lire.";
        p.body.addEventListener("pointerover", (e) => {
          const td = e.target.closest("td[data-v]");
          if (!td) return;
          const v = +td.dataset.v;
          p.readout.innerHTML = `<b>${f.esc(td.dataset.a)}</b> et <b>${f.esc(td.dataset.c)}</b> : <b>${v.toFixed(3).replace(".", ",")}</b>, ${evans(v)}`;
        });
      });
    }
  }
  loadZones();
  return () => {};
}
