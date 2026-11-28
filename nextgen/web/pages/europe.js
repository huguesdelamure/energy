// Europe (données ENTSO-E) : une vue par dashboard Grafana du dossier « Europe electricity », choisie par ?vue=.
import { choice, h, query, setQuery } from "../lib/ui.js";
import * as compare from "./europe/compare.js";
import * as correlation from "./europe/correlation.js";
import * as coverage from "./europe/coverage.js";
import * as cumulative from "./europe/cumulative.js";
import * as heat from "./europe/heat.js";
import * as mix from "./europe/mix.js";

const VIEWS = [
  ["mix", "Mix par pays", mix, "Production par filière et consommation, données ENTSO-E, heure de Paris."],
  ["comparaison", "Comparaison", compare, "Production par pays et par filière, données ENTSO-E."],
  ["heatmap", "Jour par heure", heat, "Production par jour et par heure, données ENTSO-E."],
  ["cumul", "Cumul annuel", cumulative, "Production cumulée par année et heures équivalent pleine puissance, données ENTSO-E."],
  ["couverture", "Couverture de la demande", coverage, "Part de la consommation couverte par des filières choisies, données ENTSO-E."],
  ["correlations", "Corrélations", correlation, "Corrélations entre productions et consommations des zones, données ENTSO-E."],
];

// Plage libre (?du=&au=) prise en compte par les vues datées ; le cumul annuel garde ses années.
export const FREE_RANGE = true;

export async function render(app, { signal }) {
  const q = query();
  let view = VIEWS.find((v) => v[0] === q.vue) ?? VIEWS[0];
  const head = h('<div class="title"><h1>Europe</h1><p></p></div>');
  const sub = (txt) => { head.querySelector("p").textContent = txt; };
  const body = h("<div></div>");
  let stop = null, viewCtl = null;

  const show = () => {
    stop?.();
    viewCtl?.abort();  // requêtes de la vue précédente
    viewCtl = new AbortController();
    body.replaceChildren();
    document.title = `Europe, ${view[1].toLowerCase()}, energy`;
    sub(view[3]);
    stop = view[2].render(body, { signal: AbortSignal.any([signal, viewCtl.signal]), subtitle: sub });
  };
  const nav = choice("Vue", VIEWS.map(([k, l]) => [k, l]), view[0], (k) => {
    view = VIEWS.find((v) => v[0] === k);
    // Chaque vue a ses propres réglages : on repart de l'URL de la vue seule, période libre comprise.
    const cur = new URLSearchParams(location.search), next = new URLSearchParams({ vue: k });
    for (const p of ["du", "au"]) if (cur.get(p)) next.set(p, cur.get(p));
    history.replaceState(history.state, "", `${location.pathname}?${next}`);
    show();
  });
  nav.classList.add("views");
  app.append(head, nav, body);
  if (q.vue !== view[0]) setQuery({ vue: view[0] === "mix" ? null : view[0] });
  show();
  return () => { stop?.(); viewCtl?.abort(); };
}
