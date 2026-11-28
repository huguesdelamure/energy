// Vue « Heatmap » (Grafana : Heatmap of production per countries and per types) : jour x heure, production
// sommée sur les pays et filières choisis, heure de Bruxelles.
import { get, t } from "../../lib/api.js";
import * as f from "../../lib/fmt.js";
import { heatLegend, heatmap } from "../../lib/heatmap.js";
import { choice, h, load, panel, query, setQuery } from "../../lib/ui.js";
import { countries, csv, multiPick, PTYPES, range, toolbar } from "./common.js";

const PERIODS = [["3m", "3 mois", 92], ["1a", "1 an", 365], ["2a", "2 ans", 730]];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

export function render(root, { signal }) {
  const q = query();
  let cs = csv(q.pays, ["DE", "ES", "FR"]);
  let ts = csv(q.filieres, ["solar"]);
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "1a";

  const p = panel({ title: "Production jour par heure", note: "" });
  const legend = h('<div class="legend"></div>');
  const pickC = h("<span></span>");
  const pickT = multiPick("Filières", PTYPES, ts, (v) => { ts = v; setQuery({ filieres: v.join(",") }); draw(); }, { min: 1 });
  p.tools.append(toolbar(pickC, pickT, choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); })));
  p.el.append(legend);
  const grid = h('<div class="grid one"></div>');
  grid.append(p.el);
  root.append(grid);

  countries(get, signal).then((list) => {
    pickC.replaceWith(multiPick("Pays", list.map((c) => [c.code, `${c.code} ${c.name}`]), cs, (v) => { cs = v; setQuery({ pays: v.join(",") }); draw(); }, { min: 1 }));
  });

  let stop = null;
  function draw() {
    stop?.();
    // Grafana : de J-1 an à hier minuit, jours complets.
    const { from, to } = range(PERIODS.find((x) => x[0] === period)[2], { toMidnight: true });
    load(p.body, () => get("europe/heatmap", { countries: cs.join(","), types: ts.join(","), from, to }, signal), (r) => {
      const { days, values } = r.data;
      if (!days.length) {
        legend.innerHTML = "";
        p.body.innerHTML = '<div class="state-msg"><b>Aucune production publiée pour cette sélection.</b></div>';
        return;
      }
      const all = values.flat().filter((v) => v != null);
      const [min, max] = f.extent(all);
      p.note.textContent = `${cs.join(", ")}, MW moyens par heure, heure de Bruxelles`;
      legend.innerHTML = `${heatLegend(min, max, f.int)}<span>MW ; une colonne par jour, une ligne par heure</span>`;
      stop = heatmap(p.body, {
        cols: days.map((d) => ({ t: t(d) })), rows: HOURS, values, height: 300, min, max,
        colFmt: (c) => f.date(c.t), rowFmt: (x) => `${x} h`, fmt: (v) => `${f.int(v)} MW`,
        readout: p.readout, idle: "Survoler une case pour lire la production de cette heure.",
        ariaLabel: "Production par jour et par heure",
      });
    });
  }
  draw();
  return () => stop?.();
}
