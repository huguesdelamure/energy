// Éolien et solaire : facteur de charge de l'éolien terrestre par année d'installation (registre ODRÉ), comparé
// à IRENA, dispersion par installation, couverture du registre par rapport aux chiffres RTE.
import { get } from "../lib/api.js";
import * as f from "../lib/fmt.js";
import { empty, h, load, panel, query, setQuery } from "../lib/ui.js";
import { drawWall, siteName } from "../lib/sitewall.js";
import { violins } from "../lib/violin.js";
import { xyChart } from "../lib/xy.js";

const pct = (v) => (v == null ? "–" : `${f.pct(v)} %`);
const num = (v) => /^\d{0,4}(\.\d{1,6})?$/.test(v);

export async function render(app, { signal }) {
  document.title = "Éolien et solaire, energy";
  const q = query();
  const known = await get("odre/years", {}, signal);
  if (signal.aborted) return;
  const rolling = known.meta.rolling; // registre courant : 12 mois glissants
  const prodYear = (y) => (y === rolling ? "12 derniers mois" : String(y));
  const YEARS = known.data.map((y) => [y, prodYear(y)]);
  const st = {
    years: (q.annees || String(known.meta.default)).split(",").map(Number).filter((y) => YEARS.some(([v]) => v === y)),
    min_count: num(q.min_count ?? "") && q.min_count != null ? q.min_count : "10",
    min_cf: q.min_cf != null && num(q.min_cf) ? q.min_cf : "0.01",
    max_cf: q.max_cf != null && num(q.max_cf) ? q.max_cf : "0.5",
  };
  if (!st.years.length) st.years = [known.meta.default];

  const head = h('<div class="title"><h1>Éolien et solaire</h1><p>Facteur de charge de l’éolien terrestre et parc solaire suivi en direct par RTE. Parcs en mer : <a href="/eolien-en-mer">onglet dédié</a>.</p></div>');
  const ctl = h(`<form class="panel es-ctl" aria-label="Filtres du registre">
    <fieldset><legend>Années de production</legend>${YEARS.map(([v, l]) => `<label class="chk"><input type="checkbox" value="${v}"${st.years.includes(v) ? " checked" : ""}> ${l}</label>`).join("")}</fieldset>
    <label class="ctl"><span>Installations par année, au moins</span><input class="ctl-num" name="min_count" inputmode="numeric" value="${f.esc(st.min_count)}"></label>
    <label class="ctl"><span>Facteur de charge minimal</span><input class="ctl-num" name="min_cf" inputmode="decimal" value="${f.esc(st.min_cf)}"></label>
    <label class="ctl"><span>Facteur de charge maximal</span><input class="ctl-num" name="max_cf" inputmode="decimal" value="${f.esc(st.max_cf)}"></label>
    <button class="btn" type="submit">Appliquer</button><span class="es-err" role="alert"></span>
  </form>`);
  const sol = panel({ title: "Solaire en direct", note: "MW, production horaire des 7 derniers jours ; seul parc solaire des données par groupe de RTE, où ne figure aucun parc éolien terrestre" });
  load(sol.body, () => get("solar/plants", { hours: "168" }, signal), (r) => {
    const sites = (r.data ?? []).filter((s) => s.published);
    if (!sites.length || !r.meta.from || !r.meta.last) return empty(sol.body, "Aucun parc solaire publié par RTE.");
    drawWall(sol, sites, r.meta, { groups: [["solaire", "solaire", "--fuel-solaire", ["solaire"]]], hidden: [], name: (s) => siteName(s.replace(/^PARC SOLAIRE /, "")), tag: false });
  }, { signal, rows: 3 });
  const cf = panel({ title: "Facteur de charge par année d’installation", note: "moyenne pondérée par la puissance",
    legend: '<span><i class="sw es-odre"></i>ODRÉ, parc en service</span><span><i class="sw es-irena"></i>IRENA, modélisation</span>' });
  const vi = panel({ title: "Dispersion par installation", note: "" });
  const cov = panel({ title: "Couverture du registre par rapport à RTE, par année de production", note: "références RTE de 2014 à 2022", readout: false });
  const inst = panel({ title: "Capacité installée dans l’année, ODRÉ par rapport à RTE", note: "GW", readout: false });
  const src = h(`<p class="es-src">Sources : <a href="https://odre.opendatasoft.com/explore/dataset/registre-national-installation-production-stockage-electricite-agrege/">ODRÉ, registre national des installations de production et de stockage</a> ; IRENA, <a href="https://www.irena.org/-/media/Files/IRENA/Agency/Publication/2021/Jun/IRENA_Power_Generation_Costs_2020.pdf#page=59">Renewable power generation costs 2020</a> et <a href="https://www.irena.org/-/media/Files/IRENA/Agency/Publication/2022/Jul/IRENA_Power_Generation_Costs_2021.pdf#page=64">2021</a> ; RTE, bilans électriques. Facteur de charge d’une installation : énergie injectée sur un an glissant divisée par puissance installée × 8 760 h.</p>`);
  const grid = h('<div class="grid one pg-es"></div>');
  grid.append(sol.el, ctl, cf.el, vi.el, cov.el, inst.el, src);
  app.append(head, grid);

  ctl.addEventListener("submit", (e) => {
    e.preventDefault();
    const years = [...ctl.querySelectorAll("input[type=checkbox]:checked")].map((x) => +x.value);
    const vals = Object.fromEntries(["min_count", "min_cf", "max_cf"].map((k) => [k, ctl.elements[k].value.trim()]));
    const err = ctl.querySelector(".es-err");
    if (!years.length) { err.textContent = "Choisir au moins une année."; return; }
    if (!Object.values(vals).every(num)) { err.textContent = "Nombres attendus, point décimal ; vide = pas de filtre."; return; }
    err.textContent = "";
    Object.assign(st, vals, { years });
    setQuery({ annees: years.join(","), ...vals });
    draw();
  });

  const stops = [];
  function draw() {
    stops.splice(0).forEach((s) => s?.());
    const params = { years: st.years.join(","), min_count: st.min_count, min_cf: st.min_cf, max_cf: st.max_cf };

    load(cf.body, () => get("odre/cf-vintage", params, signal), (r) => {
      const { odre, irena } = r.data;
      if (!odre.length) { cf.body.innerHTML = '<div class="state-msg"><b>Aucune année d’installation ne passe les filtres.</b></div>'; return; }
      // Plage de 40 ans : graduations tous les 5 ans.
      stops.push(xyChart(cf.body, {
        series: [
          { label: "ODRÉ", color: "var(--es-odre)", points: odre, width: 3, fmt: pct },
          { label: "IRENA", color: "var(--es-irena)", points: irena, dash: true, fmt: pct },
        ],
        xMin: 1985, xMax: Math.max(2025, rolling), yMin: 0, yMax: 0.4, height: 260, xFmt: (x) => String(Math.round(x)), yFmt: (v) => `${f.int(v * 100)} %`,
        xTitle: "année de mise en service", readout: cf.readout, ariaLabel: "Facteur de charge par année d’installation",
        idle: `ODRÉ, ${f.int(odre.length)} années d’installation, jusqu’à ${odre.at(-1)[0]} ; IRENA s’arrête à ${irena.at(-1)[0]}. Une installation compte à partir de l’année de production suivante.`,
      }));
    });

    load(vi.body, () => get("odre/violin", params, signal), (r) => {
      const c = Object.fromEntries(r.data.columns.map((k, i) => [k, i]));
      const by = new Map();
      for (const row of r.data.rows) {
        const y = row[c.year_start];
        if (!by.has(y)) by.set(y, []);
        by.get(y).push({ y: row[c.cf_inst], detail: row });
      }
      const groups = [...by.keys()].sort((a, b) => a - b).map((y) => ({ key: y, label: String(y), points: by.get(y) }));
      vi.note.textContent = `${f.int(r.data.rows.length)} installations x années de production`;
      if (!groups.length) { vi.body.innerHTML = '<div class="state-msg"><b>Aucune installation ne passe les filtres.</b></div>'; return; }
      stops.push(violins(vi.body, groups, {
        height: 340, yMin: 0, yFmt: (v) => `${f.int(v * 100)} %`, readout: vi.readout, ariaLabel: "Facteur de charge par installation",
        idle: "Un point par installation et année de production ; trait horizontal = moyenne. Survoler un point pour son détail.",
        detailFmt: (d) => `${f.esc(d[c.nom_installation] ?? "")} ${f.esc(d[c.commune] ?? "")} (${f.esc(d[c.departement] ?? "")}) ${f.int(d[c.puis_max_installee])} kW, ${f.dec1(d[c.energie_annuelle_glissante_injectee] / 1e6)} GWh, ${f.int(d[c.nb_groupes])} groupes, mise en service ${f.esc(String(d[c.date_mise_en_service] ?? ""))}, production ${prodYear(d[c.year_prod])}`,
      }));
    });

    load(cov.body, () => get("odre/coverage", params, signal), (r) => {
      const { total, installed } = r.data;
      cov.body.innerHTML = total.length
        ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Année</th><th class="num">FC ODRÉ</th><th class="num">FC RTE</th><th class="num">Production ODRÉ</th><th class="num">Production RTE</th><th class="num">Part de la production</th><th class="num">Capacité ODRÉ</th><th class="num">Capacité RTE</th><th class="num">Part de la capacité</th></tr></thead><tbody>${total
          .map((x) => `<tr><td>${prodYear(x.year)}</td><td class="num">${f.dec1(x.cf_odre)} %</td><td class="num">${f.dec1(x.cf_rte)} %</td><td class="num">${f.dec1(x.prod_odre)} TWh</td><td class="num">${f.dec1(x.prod_rte)} TWh</td><td class="num">${pct(x.prod_share)}</td><td class="num">${f.dec1(x.cap_odre)} GW</td><td class="num">${f.dec1(x.cap_rte)} GW</td><td class="num">${pct(x.cap_share)}</td></tr>`)
          .join("")}</tbody></table></div>`
        : '<div class="state-msg"><b>Aucune installation ne passe les filtres.</b></div>';
      // Tableau croisé : une ligne par année d'installation, une colonne par année de production (part ODRÉ / RTE).
      const prodYears = [...new Set(installed.map((x) => x.prod_year))].sort((a, b) => b - a);
      const instYears = [...new Set(installed.map((x) => x.inst_year))].sort((a, b) => a - b);
      const cell = new Map(installed.map((x) => [`${x.inst_year}/${x.prod_year}`, x]));
      inst.note.textContent = "GW installés dans l’année ; part ODRÉ / RTE par année de production du registre ; références RTE jusqu’à 2022";
      inst.body.innerHTML = installed.length
        ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Installation</th><th class="num">RTE</th>${prodYears
          .map((y) => `<th class="num">ODRÉ ${prodYear(y)}</th>`).join("")}</tr></thead><tbody>${instYears
          .map((iy) => `<tr><td>${iy}</td><td class="num">${f.dec1(installed.find((x) => x.inst_year === iy).cap_inst_rte)}</td>${prodYears
            .map((py) => { const x = cell.get(`${iy}/${py}`); return `<td class="num">${x ? `${f.dec1(x.cap_inst_odre)} <span class="es-share">${pct(x.share)}</span>` : "–"}</td>`; }).join("")}</tr>`)
          .join("")}</tbody></table></div>`
        : '<div class="state-msg"><b>Aucune installation ne passe les filtres.</b></div>';
    }, { rows: 5 });
  }
  draw();
}
