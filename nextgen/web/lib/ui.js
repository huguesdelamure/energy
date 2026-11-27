// Briques d'interface : panneaux, indicateurs, choix, états de chargement, réglages dans l'URL.
import { esc } from "./fmt.js";

export function h(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// Panneau : en-tête, ligne de lecture (valeur survolée), corps, légende.
export function panel({ title, note = "", legend = "", readout = true, tag = "section", tools = "" }) {
  const id = `p-${Math.random().toString(36).slice(2, 8)}`;
  const el = h(`<${tag} class="panel" aria-labelledby="${id}">
    <div class="ph"><h2 id="${id}">${esc(title)}</h2><span class="note">${note}</span>${tools}</div>
    ${readout ? '<div class="readout" aria-live="polite">&nbsp;</div>' : ""}
    <div class="body"></div>
    ${legend ? `<div class="legend">${legend}</div>` : ""}
  </${tag}>`);
  return {
    el,
    body: el.querySelector(".body"),
    readout: el.querySelector(".readout"),
    note: el.querySelector(".ph .note"),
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
  const run = async () => {
    loading(body, rows);
    try {
      const res = await fetcher();
      if (signal?.aborted) return;
      render(res);
    } catch (e) {
      if (e.name === "AbortError" || signal?.aborted) return;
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
