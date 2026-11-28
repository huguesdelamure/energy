// Éléments communs aux vues Europe : libellés des filières ENTSO-E, sélecteur multiple, légendes.
import * as f from "../../lib/fmt.js";
import { freeRange, h } from "../../lib/ui.js";

export const DAY = 86400000;

// Filières ENTSO-E (codes PSR B01..B20) ; « total » = consommation (corrélogramme seulement).
export const PTYPES = [
  ["biomass", "biomasse"], ["fossil_brown_coal_lignite", "lignite"], ["fossil_coal_derived_gas", "gaz dérivé du charbon"],
  ["fossil_gas", "gaz"], ["fossil_hard_coal", "houille"], ["fossil_oil", "fioul"], ["fossil_oil_shale", "schiste bitumineux"],
  ["fossil_peat", "tourbe"], ["geothermal", "géothermie"], ["hydro_pumped_storage", "STEP"],
  ["hydro_run_of_river_and_poundage", "hydraulique fil de l’eau"], ["hydro_water_reservoir", "hydraulique lacs"],
  ["marine", "énergies marines"], ["nuclear", "nucléaire"], ["other", "autres"], ["other_renewable", "autres renouvelables"],
  ["solar", "solaire"], ["waste", "déchets"], ["wind_offshore", "éolien en mer"], ["wind_onshore", "éolien terrestre"],
];
const PT = Object.fromEntries([...PTYPES, ["total", "consommation"]]);
export const ptLabel = (p) => PT[p] ?? p;

// « FR nuclear » -> « FR nucléaire ».
export const metricLabel = (m) => {
  const i = m.indexOf(" ");
  return i < 0 ? ptLabel(m) : `${m.slice(0, i)} ${ptLabel(m.slice(i + 1))}`;
};

export const csv = (v, dflt) => (v ? v.split(",").filter(Boolean) : dflt);

// Liste des pays publiés (code, nom), chargée une fois par page.
let countriesReq = null;
export function countries(get, signal) {
  countriesReq ??= get("europe/countries", {}, signal).then((r) => r.data).catch((e) => { countriesReq = null; throw e; });
  return countriesReq;
}

/**
 * Sélecteur multiple compact : un bouton résume la sélection, la liste à cocher s'ouvre dessous.
 * onChange(values) est appelé à la fermeture, si la sélection a changé. max : nombre de cases cochables.
 */
export function multiPick(label, options, selected, onChange, { max = 99, min = 0 } = {}) {
  let sel = new Set(selected);
  const el = h(`<details class="mpick"><summary aria-label="${f.esc(label)}"><span class="ml">${f.esc(label)}</span> <span class="mv"></span></summary>
    <div class="mlist" role="group" aria-label="${f.esc(label)}">${options
      .map(([v, l]) => `<label><input type="checkbox" value="${f.esc(v)}"${sel.has(v) ? " checked" : ""}> ${f.esc(l)}</label>`)
      .join("")}</div></details>`);
  const summary = () => {
    const names = options.filter(([v]) => sel.has(v)).map(([v, l]) => (options.length > 30 ? v : l));
    el.querySelector(".mv").textContent = names.length ? (names.length > 4 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ")) : "aucun";
    el.querySelectorAll("input").forEach((i) => { i.disabled = !i.checked && sel.size >= max; });
  };
  let before = [...sel].join(",");
  el.addEventListener("change", (e) => {
    const i = e.target;
    if (i.checked) sel.add(i.value);
    else if (sel.size > min) sel.delete(i.value);
    else i.checked = true;
    summary();
  });
  el.addEventListener("toggle", () => {
    if (el.open) { before = [...sel].join(","); return; }
    const now = options.filter(([v]) => sel.has(v)).map(([v]) => v);
    if (now.join(",") !== before) onChange(now);
  });
  // Ferme au clic en dehors, comme une liste déroulante.
  const outside = (e) => {
    if (!el.isConnected) return document.removeEventListener("pointerdown", outside);  // vue ou page quittée
    if (el.open && !el.contains(e.target)) el.open = false;
  };
  document.addEventListener("pointerdown", outside);
  el.set = (vals) => {
    sel = new Set(vals);
    el.querySelectorAll("input").forEach((i) => { i.checked = sel.has(i.value); });
    summary();
  };
  summary();
  return el;
}

// Ligne d'outils d'un panneau (sélecteurs + choix), qui passe à la ligne sur mobile.
export function toolbar(...items) {
  const t = h('<div class="etools"></div>');
  t.append(...items);
  return t;
}

// Légende HTML d'un ensemble de séries { label, color, dash }.
export function legendHtml(series) {
  return series
    .map((s) => `<span><i class="sw ln${s.dash ? ` ${s.dash === true ? "dash" : s.dash}` : ""}" style="--c: ${s.color}"></i>${f.esc(s.label)}</span>`)
    .join("");
}

// Couleur ordinale d'une année i sur n (claire = ancienne, soutenue = récente).
export const ordColor = (i, n) => `color-mix(in oklch, var(--ord-hi) ${Math.round((100 * i) / Math.max(1, n - 1))}%, var(--ord-lo))`;

// Bornes d'une période glissante en jours, arrondie à minuit de Paris si demandé.
export function range(days, { toMidnight = false, endOffsetDays = 0 } = {}) {
  const fr = freeRange(); // plage libre de l'URL : prioritaire sur la période du panneau
  if (fr) return { from: fr.from.toISOString(), to: fr.to.toISOString() };
  const to = new Date();
  if (toMidnight) to.setTime(f.parisMidnight(to.getTime()));
  to.setTime(to.getTime() - endOffsetDays * DAY);
  return { from: new Date(to - days * DAY).toISOString(), to: to.toISOString() };
}
