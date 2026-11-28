// Vue « Couverture de la demande » (Grafana : Coverage of demand duration curve and distribution) : production des
// filières choisies / consommation, heure par heure, pour 1 à 3 ensembles pays x filières : monotone, histogramme
// (lissage LOESS en option), statistiques.
import { get } from "../../lib/api.js";
import * as f from "../../lib/fmt.js";
import { choice, h, load, panel, query, setQuery } from "../../lib/ui.js";
import { xyChart } from "../../lib/xy.js";
import { countries, csv, legendHtml, multiPick, ptLabel, PTYPES, range, toolbar } from "./common.js";
import { loess } from "./loess.js";

const PERIODS = [["7j", "7 j", 7], ["30j", "30 j", 30], ["1a", "1 an", 365]];
const DTYPES = ["hydro_water_reservoir", "nuclear", "other_renewable", "solar", "wind_offshore", "wind_onshore", "hydro_run_of_river_and_poundage"];
const DEFAULT_C = [["FR"], ["DE"], ["ES"]];
const PT19 = PTYPES.filter(([v]) => v !== "other"); // liste du dashboard d'origine, sans « other »
const pc = (v) => (v == null ? "–" : `${f.dec1(v)} %`);

export function render(root, { signal }) {
  const q = query();
  const sets = [1, 2, 3].map((i) => ({
    c: q[`pays${i}`] === "aucun" ? [] : csv(q[`pays${i}`], DEFAULT_C[i - 1]),
    t: csv(q[`filieres${i}`], DTYPES),
  }));
  let scale = q.echelle === "oui";
  let smooth = q.loess !== "non";
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "30j";

  const cfg = panel({ title: "Ensembles comparés", note: "production des filières / consommation des pays", readout: false });
  const dur = panel({ title: "Monotone de couverture", note: "part du temps où la couverture est atteinte ou dépassée" });
  const his = panel({ title: "Distribution de la couverture", note: "" });
  const stats = panel({ title: "Statistiques", note: "", readout: false });
  const legend = h('<div class="legend"></div>');
  dur.el.append(legend);
  const rows = h('<div class="covsets"></div>');
  cfg.body.append(rows);
  cfg.tools.append(toolbar(
    choice("Mise à l’échelle", [["non", "production brute"], ["oui", "production ramenée à la consommation"]], scale ? "oui" : "non", (v) => { scale = v === "oui"; setQuery({ echelle: scale ? "oui" : null }); draw(); }),
    choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); }),
  ));
  his.tools.append(choice("Lissage", [["oui", "LOESS"], ["non", "brut"]], smooth ? "oui" : "non", (v) => { smooth = v === "oui"; setQuery({ loess: smooth ? null : "non" }); draw(false); }));
  const grid = h('<div class="grid one"></div>');
  const grid2 = h('<div class="grid even"></div>');
  grid.append(cfg.el);
  grid2.append(dur.el, his.el);
  const grid3 = h('<div class="grid one"></div>');
  grid3.append(stats.el);
  root.append(grid, grid2, grid3);

  countries(get, signal).then((list) => {
    rows.replaceChildren(...sets.map((s, k) => {
      const row = h(`<div class="covset"><i class="sw" style="--c: var(--cat-${k + 1})"></i><b>Série ${k + 1}</b></div>`);
      row.append(
        multiPick("Pays", list.map((c) => [c.code, `${c.code} ${c.name}`]), s.c, (v) => { s.c = v; setQuery({ [`pays${k + 1}`]: v.length ? v.join(",") : "aucun" }); draw(); }),
        multiPick("Filières", PT19, s.t, (v) => { s.t = v; setQuery({ [`filieres${k + 1}`]: v.join(",") }); draw(); }, { min: 1 }),
      );
      return row;
    }));
  });

  let stops = [];
  let last = null;
  function draw(refetch = true) {
    stops.forEach((s) => s());
    stops = [];
    const { from, to } = range(PERIODS.find((x) => x[0] === period)[2]);
    const params = { from, to, scale: String(scale) };
    sets.forEach((s, k) => { params[`countries${k + 1}`] = s.c.length ? s.c.join(",") : "null"; params[`types${k + 1}`] = s.t.join(","); });
    const req = refetch || !last ? get("europe/coverage", params, signal) : last;
    last = req;
    const named = (r) => r.data.series.map((s, k) => s && s.cum.length ? { ...s, k, label: `Série ${k + 1} : ${s.countries.join(", ")}`, color: `var(--cat-${k + 1})` } : null).filter(Boolean);
    const empty = (pnl) => { pnl.body.innerHTML = '<div class="state-msg"><b>Aucun ensemble avec production et consommation publiées.</b><span>Choisir au moins un pays dans une série.</span></div>'; };
    load(dur.body, () => req, (r) => {
      const ss = named(r);
      legend.innerHTML = legendHtml(ss.map((s) => ({ label: `${s.label} (${s.types.map(ptLabel).join(", ")})`, color: s.color })));
      if (!ss.length) return empty(dur);
      stops.push(xyChart(dur.body, {
        series: ss.map((s) => ({ label: `série ${s.k + 1}`, color: s.color, points: s.cum, fmt: pc })),
        xMin: 0, xMax: 100, yMin: 0, height: 280, xFmt: (v) => `${f.int(v)} %`, yFmt: (v) => `${f.int(v)} %`,
        xTitle: "part du temps", refs: [{ y: 100 }], readout: dur.readout,
        idle: "Couverture atteinte ou dépassée pendant la part du temps lue en abscisse ; tirets : 100 %.",
        ariaLabel: "Monotone de couverture de la demande",
      }));
    });
    load(his.body, () => req, (r) => {
      const ss = named(r);
      his.note.textContent = smooth ? "% du temps par point de couverture, lissé (LOESS 0,1)" : "% du temps par point de couverture";
      if (!ss.length) return empty(his);
      stops.push(xyChart(his.body, {
        series: ss.map((s) => ({ label: `série ${s.k + 1}`, color: s.color, points: smooth ? loess(s.histo, 0.1) : s.histo, fmt: (v) => `${f.dec1(v)} %` })),
        yMin: 0, height: 280, xFmt: (v) => `${f.int(v)} %`, yFmt: f.dec1, xTitle: "couverture", refs: [{ x: 100 }], readout: his.readout,
        idle: "Densité : part du temps passée à chaque niveau de couverture.", ariaLabel: "Distribution de la couverture de la demande",
      }));
    });
    load(stats.body, () => req, (r) => {
      const ss = named(r);
      if (!ss.length) return empty(stats);
      stats.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Série</th><th class="num">Min</th><th class="num">Max</th><th class="num">Moyenne</th><th class="num">Moyenne plafonnée à la consommation</th></tr></thead><tbody>${ss
        .map((s) => `<tr><td class="nowrap"><i class="sw" style="--c: ${s.color}"></i> ${f.esc(s.label)}</td><td class="num">${pc(s.stats.min_share * 100)}</td><td class="num">${pc(s.stats.max_share * 100)}</td><td class="num">${pc(s.stats.sum_share * 100)}</td><td class="num">${pc(s.stats.sum_share_limit_cons * 100)}</td></tr>`)
        .join("")}</tbody></table></div><p class="enote">Moyenne : production totale / consommation totale. Plafonnée : la production au-delà de la consommation de chaque heure (exportée ou perdue) n’est pas comptée.</p>`;
    });
  }
  draw();
  return () => stops.forEach((s) => s());
}
