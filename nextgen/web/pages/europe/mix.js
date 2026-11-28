// Vue « Mix » : production horaire d'un pays par famille de filières, stockage, consommation.
import { get } from "../../lib/api.js";
import * as f from "../../lib/fmt.js";
import { stackChart } from "../../lib/stack.js";
import { choice, freeRange, h, kpis, load, panel, query, setQuery } from "../../lib/ui.js";
import { countries, DAY } from "./common.js";

const PERIODS = [["2j", "2 j", 2], ["7j", "7 j", 7], ["31j", "31 j", 31], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365], ["tout", "depuis 2015", null]];
const LOW_CARBON = new Set(["nucleaire", "hydraulique", "eolien", "solaire", "bio"]);

export function render(root, { signal, subtitle }) {
  const q = query();
  let country = (q.pays || "FR").toUpperCase();
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "7j";

  const kpiSlot = h("<div></div>");
  const mix = panel({ title: "Production par filière", note: "", readout: false });
  const select = h('<select class="ctl-select" aria-label="Pays"></select>');
  const tools = h('<div class="etools"></div>');
  tools.append(select, choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); }));
  mix.tools.append(tools);
  const wrap = h('<div class="mixwrap"><div class="plot"></div><div class="mixleg"></div></div>');
  const grid = h('<div class="grid one"></div>');
  grid.append(mix.el);
  root.append(kpiSlot, grid);

  countries(get, signal).then((list) => {
    select.innerHTML = list.map((c) => `<option value="${f.esc(c.code)}"${c.code === country ? " selected" : ""}>${f.esc(c.name)}</option>`).join("");
  });
  select.addEventListener("change", () => { country = select.value; setQuery({ pays: country }); draw(); });

  let stop = null;
  function draw() {
    stop?.();
    const days = PERIODS.find((p) => p[0] === period)[2];
    const fr = freeRange();
    const to = fr?.to ?? new Date();
    const from = fr?.from ?? (days ? new Date(to - days * DAY) : new Date("2015-01-01T00:00:00+01:00"));
    load(mix.body, () => get("europe/mix", { country, from: from.toISOString(), to: to.toISOString() }, signal), (r) => {
      const d = r.data;
      mix.note.textContent = `moyennes ${{ hour: "horaires", day: "journalières", week: "hebdomadaires", month: "mensuelles" }[d.step]}, MW`;
      subtitle(`${d.name}, données ENTSO-E, heure de Paris.`);
      if (!d.times.length) {
        kpiSlot.replaceChildren();
        mix.body.innerHTML = '<div class="state-msg"><b>Aucune production publiée sur la période.</b></div>';
        return;
      }
      const i = d.times.length - 1;
      const total = d.families.reduce((s, fm) => s + (fm.values[i] ?? 0), 0);
      const low = d.families.filter((fm) => LOW_CARBON.has(fm.key)).reduce((s, fm) => s + (fm.values[i] ?? 0), 0);
      const lastLoad = d.load.findLast((v) => v != null);
      const loadAt = d.load[i];
      kpiSlot.replaceChildren(kpis([
        { label: "Production", value: f.gw(total), unit: "GW", sub: d.step === "hour" ? f.dateTime(Date.parse(d.last)) : `moyenne ${{ day: "du", week: "de la semaine du", month: "du mois de" }[d.step]} ${d.step === "month" ? f.monthYear(Date.parse(d.times.at(-1))) : f.date(Date.parse(d.times.at(-1)))}` },
        { label: "Bas carbone", value: f.pct(total ? low / total : null), unit: "%", sub: "nucléaire, hydraulique, éolien, solaire, bio" },
        { label: "Consommation", value: f.gw(loadAt), unit: "GW", sub: loadAt == null ? (lastLoad == null ? "non publiée sur la période" : "en retard sur la production") : "même période" },
        { label: "Fossile", value: f.pct(total ? (total - low) / total : null), unit: "%", sub: "charbon, gaz, fioul et autres" },
      ]));
      mix.body.replaceChildren(wrap);
      stop = stackChart(wrap.querySelector(".plot"), wrap.querySelector(".mixleg"), d);
    });
  }
  draw();
  return () => stop?.();
}
