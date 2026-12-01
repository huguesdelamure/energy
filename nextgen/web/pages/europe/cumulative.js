// Vue « Cumul annuel » (Grafana : Cumulative yearly production) : production cumulée depuis le 1er janvier et heures
// équivalent pleine puissance, une courbe par année superposée sur l'année en cours ; table des capacités A68.
import { get, t } from "../../lib/api.js";
import { timeChart, yearColor } from "../../lib/chart.js";
import * as f from "../../lib/fmt.js";
import { h, load, panel, query, setQuery } from "../../lib/ui.js";
import { countries, csv, multiPick, ptLabel, PTYPES, toolbar } from "./common.js";

export function render(root, { signal }) {
  const q = query();
  const thisYear = +f.parisDay().slice(0, 4);
  const YEARS = Array.from({ length: thisYear - 2014 }, (_, i) => String(thisYear - i));
  let cs = csv(q.pays, ["DE", "FR", "ES"]);
  let ts = csv(q.filieres, ["solar"]);
  let ys = csv(q.annees, YEARS);

  const energy = panel({ title: "Production cumulée depuis le 1er janvier", note: "TWh" });
  const flh = panel({ title: "Heures équivalent pleine puissance", note: "production cumulée / capacité installée au 1er janvier" });
  const caps = panel({ title: "Capacités installées déclarées", note: "ENTSO-E A68, GW", readout: false });
  const pickC = h("<span></span>");
  const pickT = multiPick("Filières", PTYPES, ts, (v) => { ts = v; setQuery({ filieres: v.join(",") }); draw(); }, { min: 1 });
  const pickY = multiPick("Années", YEARS.map((y) => [y, y]), ys, (v) => { ys = v; setQuery({ annees: v.length === YEARS.length ? null : v.join(",") }); draw(); }, { min: 1 });
  energy.tools.append(toolbar(pickC, pickT, pickY));
  const grid = h('<div class="grid even"></div>');
  grid.append(energy.el, flh.el);
  const grid2 = h('<div class="grid one"></div>');
  grid2.append(caps.el);
  root.append(grid, grid2);

  countries(get, signal).then((list) => {
    pickC.replaceWith(multiPick("Pays", list.map((c) => [c.code, `${c.code} ${c.name}`]), cs, (v) => { cs = v; setQuery({ pays: v.join(",") }); draw(); }, { min: 1 }));
  });

  let stops = [];
  function draw() {
    stops.forEach((s) => s());
    stops = [];
    const req = get("europe/cumulative", { countries: cs.join(","), types: ts.join(","), years: ys.join(",") }, signal);
    const x0 = Date.parse(`${thisYear}-01-01T00:00:00+01:00`), x1 = Date.parse(`${thisYear + 1}-01-01T00:00:00+01:00`);
    const chart = (pnl, col, unit, fmt) => load(pnl.body, () => req, (r) => {
      const entries = Object.entries(r.data.series).filter(([, pts]) => pts.length);
      if (!entries.length) { pnl.body.innerHTML = '<div class="state-msg"><b>Aucune donnée pour cette sélection.</b></div>'; return; }
      if (col === 2) {
        const none = entries.filter(([, pts]) => pts.every((p) => p[2] == null)).map(([y]) => y);
        pnl.note.textContent = `production cumulée / capacité installée de l’année${none.length ? ` ; sans capacité publiée : ${none.join(", ")}` : ""}`;
      }
      const series = entries.map(([y, pts]) => ({
        label: y, cls: y === String(thisYear) ? "s1 thick" : "s1", color: yearColor(y, thisYear), fmt: (v) => `${fmt(v)} ${unit}`,
        points: pts.map((p) => [t(p[0]), p[col]]),
      })).filter((s) => s.points.some((p) => p[1] != null));
      const max = f.extent(series.flatMap((s) => s.points.map((p) => p[1] ?? 0)))[1];
      const yf = max < 10 ? f.dec1 : f.int;
      stops.push(timeChart(pnl.body, {
        x0, x1, height: 280, yFmt: yf, series, panel: pnl, param: col === 1 ? "cumul_masque" : "heures_masque", delta: String(thisYear), readout: pnl.readout, tFmt: f.day,
        idle: entries.map(([y, pts]) => `${y} <b>${yf(pts.at(-1)[col])}</b>`).join(" "),
        ariaLabel: pnl.el.querySelector("h2").textContent,
      }));
    });
    chart(energy, 1, "TWh", f.dec1);
    chart(flh, 2, "h", f.int);
    load(caps.body, () => req, (r) => {
      const rows = r.data.capacities;
      if (!rows.length) { caps.body.innerHTML = '<div class="state-msg"><b>Aucune capacité déclarée pour cette sélection.</b></div>'; return; }
      const years = [...new Set(rows.map((x) => x.year))].sort();
      const keys = [...new Set(rows.map((x) => `${x.country}|${x.type}`))].sort();
      const val = Object.fromEntries(rows.map((x) => [`${x.country}|${x.type}|${x.year}`, x.mw]));
      caps.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Pays</th><th>Filière</th>${years.map((y) => `<th class="num">${y}</th>`).join("")}</tr></thead><tbody>${keys
        .map((k) => {
          const [c, ty] = k.split("|");
          return `<tr><td>${f.esc(c)}</td><td>${f.esc(ptLabel(ty))}</td>${years.map((y) => `<td class="num">${val[`${k}|${y}`] == null ? "–" : f.dec1(val[`${k}|${y}`] / 1000)}</td>`).join("")}</tr>`;
        })
        .join("")}</tbody></table></div>`;
    });
  }
  draw();
  return () => stops.forEach((s) => s());
}
