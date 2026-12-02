// Briques d'interface : panneaux, indicateurs, choix, états de chargement, réglages dans l'URL.
import { DAY, esc, parisDay, parisMidnight, validDate } from "./fmt.js";

export function h(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Unités gardées visibles dans l'en-tête ; le reste de la note passe dans l'infobulle.
const UNIT = /^(k?W|[MGT]Wh?|MW moyens|EUR\/MWh|€\/MWh|gCO2e\/kWh|Mt CO2e|%)(?=\s|$)/;

export const infoButton = (text) =>
  text ? `<button type="button" class="info" aria-label="${esc(text)}" data-tip="${esc(text)}">?</button>` : "";

// Panneau : en-tête, ligne de lecture (valeur survolée), corps, légende.
// info(texte) ajoute une explication durable à l'infobulle, en plus de la note.
export function panel({ title, note = "", legend = "", readout = true, tag = "section", tools = "" }) {
  const id = `p-${Math.random().toString(36).slice(2, 8)}`;
  const el = h(`<${tag} class="panel" aria-labelledby="${id}">
    <div class="ph"><h2 id="${id}">${esc(title)}</h2><span class="tipslot"></span><span class="note"></span>${tools}</div>
    ${readout ? '<div class="readout" aria-live="polite">&nbsp;</div>' : ""}
    <div class="body"></div>
    ${legend ? `<div class="legend">${legend}</div>` : ""}
  </${tag}>`);
  const noteEl = el.querySelector(".ph .note"), slot = el.querySelector(".ph .tipslot");
  let text = "", extra = [];
  const paint = () => {
    const units = [...new Set(text.split(/\s*[,;]\s*/).map((c) => c.match(UNIT)?.[1]).filter(Boolean))];
    noteEl.textContent = units.join(", ");
    const tip = [units.join(", ") === text.trim() ? "" : text, ...extra].filter(Boolean).join(". ");
    slot.innerHTML = infoButton(tip ? tip[0].toUpperCase() + tip.slice(1) : "");
  };
  const set = (v) => { text = String(v ?? ""); paint(); };
  set(note);
  return {
    el,
    body: el.querySelector(".body"),
    readout: el.querySelector(".readout"),
    note: { set textContent(v) { set(v); }, get textContent() { return text; } },
    info: (v) => { extra = [v]; paint(); },
    tools: el.querySelector(".ph"),
  };
}

export function loading(body, rows = 0) {
  body.innerHTML = rows
    ? `<div class="pb" aria-busy="true">${'<div class="skel skel-line"></div>'.repeat(rows)}</div>`
    : '<div class="skel skel-block" aria-busy="true"></div>';
}

export function failed(body, err, retry) {
  body.innerHTML = `<div class="state-msg error" role="alert"><b>Données indisponibles.</b><span>${esc(err.message)}</span>${retry ? '<button class="btn" type="button">Réessayer</button>' : ""}</div>`;
  if (retry) body.querySelector("button").addEventListener("click", retry);
}

export function empty(body, what, hint = "") {
  body.innerHTML = `<div class="state-msg"><b>${esc(what)}</b>${hint ? `<span>${hint}</span>` : ""}</div>`;
}

// Charge une région : squelette, puis rendu ou message d'erreur avec relance.
export async function load(body, fetcher, render, { rows = 0, signal } = {}) {
  // Numéro de chargement par région : quand on change vite de réglage, seule la dernière réponse est rendue.
  const run = async () => {
    const seq = (body.loadSeq = (body.loadSeq ?? 0) + 1);
    const stale = () => signal?.aborted || body.loadSeq !== seq;
    loading(body, rows);
    try {
      const res = await fetcher();
      if (stale()) return;
      render(res);
    } catch (e) {
      if (e.name === "AbortError" || stale()) return;
      console.error(e);
      failed(body, e, run);
    }
  };
  return run();
}

export function kpis(items) {
  return h(`<div class="kpis">${items
    .map(
      (k) => `<div class="kpi${k.hot ? " hot" : ""}"><small>${k.label}</small><span class="v">${k.value}${k.unit ? `<i>${k.unit}</i>` : ""}</span><span class="s">${k.sub ?? "&nbsp;"}</span></div>`,
    )
    .join("")}</div>`);
}

// Cellules jointes, une seule pressée.
export function choice(label, options, current, onChange) {
  const el = h(`<div class="choice" role="group" aria-label="${esc(label)}">${options
    .map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${v === current}">${esc(l)}</button>`)
    .join("")}</div>`);
  el.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.getAttribute("aria-pressed") === "true") return;
    el.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x === b));
    onChange(b.dataset.v);
  });
  return el;
}

// Réglages de page dans l'URL (?periode=1a&tranche=CAT1), sans recharger.
export function query() {
  return Object.fromEntries(new URLSearchParams(location.search));
}

export function setQuery(patch) {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(patch)) v == null || v === "" ? q.delete(k) : q.set(k, v);
  const s = q.toString();
  history.replaceState(history.state, "", location.pathname + (s ? `?${s}` : ""));
}

// Plage libre « du … au … » (?du=AAAA-MM-JJ&au=AAAA-MM-JJ, jours de Paris, « au » inclus), équivalent du sélecteur de
// temps global de Grafana. Les pages qui la gèrent l'utilisent à la place de leurs périodes prédéfinies.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export function freeRange() {
  const q = new URLSearchParams(location.search);
  const du = q.get("du"), au = q.get("au");
  if (!ISO_DAY.test(du || "") || !ISO_DAY.test(au || "") || !validDate(du) || !validDate(au) || du > au) return null;
  // Fin = minuit du lendemain à Paris (23 ou 25 h les jours de changement d'heure, pas « minuit + 24 h »).
  const next = new Date(Date.parse(`${au}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  const from = parisMidnight(du), to = parisMidnight(next);
  return { du, au, from: new Date(from), to: new Date(to), days: Math.round((to - from) / DAY) };
}

// Contrôle de la plage libre, affiché par le routeur au-dessus des pages qui la gèrent.
export function freeRangeControl(onChange) {
  const r = freeRange();
  const today = parisDay();
  const el = h(`<form class="frange" aria-label="Période libre">
    <span class="lbl">Période libre</span>
    <label>du <input type="date" name="du" min="2015-01-01" max="${today}" value="${r?.du ?? ""}" required></label>
    <label>au <input type="date" name="au" min="2015-01-01" max="${today}" value="${r?.au ?? ""}" required></label>
    <button class="btn" type="submit">Appliquer</button>
    ${r ? '<button class="btn" type="button" data-clear>Revenir aux périodes</button><span class="note">les choix de période des panneaux sont ignorés</span>' : ""}
  </form>`);
  el.addEventListener("submit", (e) => {
    e.preventDefault();
    const du = el.du.value, au = el.au.value;
    if (!du || !au || du > au) return;
    setQuery({ du, au });
    onChange();
  });
  el.querySelector("[data-clear]")?.addEventListener("click", () => { setQuery({ du: null, au: null }); onChange(); });
  return el;
}
