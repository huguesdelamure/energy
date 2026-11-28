// Vue « Comparaison » (Grafana : Production per countries and per types) : une courbe par pays x filière.
// Couleur = pays (6 teintes), trait = filière (6 motifs) ; au-delà de 6 pays, le motif change aussi par groupe de 6
// pays : chaque couple (couleur, motif) reste unique jusqu'à 36 séries, sans couleur recyclée à l'identique.
import { get, t } from "../../lib/api.js";
import { timeChart } from "../../lib/chart.js";
import * as f from "../../lib/fmt.js";
import { choice, h, load, panel, query, setQuery } from "../../lib/ui.js";
import { countries, csv, legendHtml, multiPick, ptLabel, PTYPES, range, toolbar } from "./common.js";

const PERIODS = [["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365], ["tout", "depuis 2015", Math.ceil((Date.now() - Date.parse("2015-01-01T00:00:00+01:00")) / 86400000)]];
const DASHES = ["", "6 3", "1.5 3", "10 3 2 3", "14 5", "3 6"];
const DASH_LEGEND = ["", "dash", "dot", "dash", "dash", "dot"];
// Styles disponibles : 6 couleurs x 6 motifs ; il en faut un motif par filière et par groupe de 6 pays.
const fits = (nc, nt) => Math.ceil(nc / 6) * nt <= DASHES.length;
// Garde l'ordre (donc la couleur ou le motif) des valeurs déjà choisies ; les nouvelles prennent la suite.
const keep = (prev, next) => [...prev.filter((x) => next.includes(x)), ...next.filter((x) => !prev.includes(x))];

export function render(root, { signal }) {
  const q = query();
  let ts = csv(q.filieres, ["nuclear", "solar", "wind_onshore"]).slice(0, 6);
  let cs = csv(q.pays, ["DE", "FR", "ES"]).slice(0, 6 * Math.floor(DASHES.length / ts.length));
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "7j";

  const p = panel({ title: "Production par pays et par filière", note: "" });
  const legend = h('<div class="legend"></div>');
  const pickC = h("<span></span>");
  const pickT = multiPick("Filières", PTYPES, ts, (v) => { ts = keep(ts, v); setQuery({ filieres: ts.join(",") }); draw(); }, { max: 6, min: 1 });
  p.tools.append(toolbar(pickC, pickT, choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); })));
  p.el.append(legend);
  const grid = h('<div class="grid one"></div>');
  grid.append(p.el);
  root.append(grid);

  countries(get, signal).then((list) => {
    pickC.replaceWith(multiPick("Pays", list.map((c) => [c.code, `${c.code} ${c.name}`]), cs, (v) => { cs = keep(cs, v); setQuery({ pays: cs.join(",") }); draw(); }, { max: 36, min: 1 }));
  });

  let stop = null;
  function draw() {
    stop?.();
    if (!fits(cs.length, ts.length)) {
      p.body.innerHTML = `<div class="state-msg"><b>Trop de séries pour les distinguer : ${cs.length} pays x ${ts.length} filières.</b><span>Jusqu’à 6 filières pour 6 pays, 3 pour 12, 2 pour 18, 1 pour 36.</span></div>`;
      return;
    }
    const { from, to } = range(PERIODS.find((x) => x[0] === period)[2]);
    load(p.body, () => get("europe/compare", { countries: cs.join(","), types: ts.join(","), from, to }, signal), (r) => {
      const { step, series } = r.data;
      p.note.textContent = { native: "pas publié (15 min à 1 h selon le pays)", hour: "moyennes horaires", day: "moyennes journalières" }[step] + ", MW";
      const list = [];
      cs.forEach((c, i) => ts.forEach((ty, j) => {
        const pts = series[`${c} ${ty}`];
        if (!pts?.length) return;
        // La couleur et le motif passent par style : timeChart n'a pas d'option de tirets.
        const k = Math.floor(i / 6) * ts.length + j; // motif : filière, puis groupe de 6 pays
        list.push({
          label: `${c} ${ptLabel(ty)}`, cls: "s1", fmt: f.int,
          color: `var(--cat-${(i % 6) + 1})${DASHES[k] ? `; stroke-dasharray: ${DASHES[k]}` : ""}`,
          legendColor: `var(--cat-${(i % 6) + 1})`, dash: DASH_LEGEND[k],
          points: pts.map(([a, v]) => [t(a), v]),
        });
      }));
      if (!list.length) {
        legend.innerHTML = "";
        p.body.innerHTML = '<div class="state-msg"><b>Aucune production publiée pour cette sélection.</b><span>Toutes les filières n’existent pas dans tous les pays.</span></div>';
        return;
      }
      const all = list.flatMap((s) => s.points);
      const max = f.extent(all.map((x) => x[1]))[1];
      const big = max >= 5000;
      legend.innerHTML = legendHtml(list.map((s) => ({ label: s.label, color: s.legendColor, dash: s.dash })));
      stop = timeChart(p.body, {
        x0: f.extent(all.map((x) => x[0]))[0], x1: f.extent(all.map((x) => x[0]))[1], height: 300,
        yFmt: big ? (v) => f.int(v / 1000) : f.int, series: list, readout: p.readout,
        tFmt: step === "day" ? f.date : f.dateTime,
        idle: `Survoler pour lire chaque série. Axe en ${big ? "GW" : "MW"}.`,
        ariaLabel: "Production par pays et par filière",
      });
    });
  }
  draw();
  return () => stop?.();
}
