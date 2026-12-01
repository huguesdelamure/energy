// Mur de sites (centrales thermiques, parcs éoliens en mer et solaires) et table des indisponibilités REMIT, communs
// aux pages thermique, eolien-en-mer et eolien-solaire.
import { t } from "./api.js";
import * as f from "./fmt.js";
import { choice, empty, h, load, query, setQuery } from "./ui.js";

const HOUR = 3600000;

// Type de site (thermal/*, offshore/*, solar/*) : libellé court, token de couleur.
const KINDS = {
  gaz: ["gaz", "--fuel-gaz"],
  charbon: ["charbon", "--fuel-charbon"],
  fioul: ["fioul", "--thermal-fioul"],
  biomasse: ["biomasse", "--fuel-bio"],
  autre: ["autre", "--fuel-autres"],
  stockage: ["batterie", "--fuel-autres"],
  eolien_mer: ["éolien en mer", "--fuel-eolien"],
  solaire: ["solaire", "--fuel-solaire"],
};
export const kindOf = (k) => KINDS[k] ?? [k || "?", "--color-muted"];
export const kindTag = (k) => `<span class="tag tt" style="--pc: var(${kindOf(k)[1]})">${f.esc(kindOf(k)[0])}</span>`;

const CHARGING = new Set(["autre", "stockage"]);

// Noms en capitales (RTE) en casse de titre : « PONT SUR SAMBRE » -> « Pont sur Sambre ».
// Sigles et noms à chiffres (DK6, CPCU, BESS AFD7) gardés en capitales.
const SMALL = new Set(["du", "de", "des", "les", "la", "le", "sur", "en", "et"]);
const ACRONYMS = new Set(["cpcu", "spem", "bess", "ccg", "tac", "edf"]);
export function siteName(s) {
  return String(s ?? "").toLowerCase().replace(/\s+\)/g, ")").replace(/[a-zà-öø-ÿ0-9]+/g, (w, i, all) => {
    if (ACRONYMS.has(w) || /\d/.test(w)) return w.toUpperCase();
    if (w === "d" && all[i + 1] === "'") return w;
    if (i > 0 && SMALL.has(w) && all[i - 1] !== "(") return w;
    return w[0].toUpperCase() + w.slice(1);
  });
}

// Fonctions d'arrêt d'un panneau (observateurs de taille) : remises à zéro à chaque retracé.
export function stopper(all) {
  let fns = [];
  const s = { reset() { fns.forEach((fn) => fn?.()); fns = []; }, add(fn) { fns.push(fn); } };
  all.push(() => s.reset());
  return s;
}

// Graduations en MW : multiples ronds (100 à 1000, 4 traits au plus sous la capacité), plus la capacité. Sous zéro,
// mêmes multiples jusqu'au minimum de la fenêtre, seulement si ce minimum compte (une charge de batterie, pas le −1 MW
// des auxiliaires d'une centrale arrêtée).
function axis(cap, lo) {
  const step = [100, 200, 300, 400, 500, 1000].find((s) => cap / s <= 4) ?? 1000;
  const pos = [];
  for (let v = 0; v < cap * 0.88; v += step) pos.push(v);
  const neg = [];
  let bottom = 0;
  if (lo < -Math.max(20, 0.05 * cap)) {
    bottom = -Math.ceil(-lo / step) * step;
    for (let v = -step; v >= bottom; v -= step) neg.unshift(v);
  }
  return { ticks: [...neg, ...pos], bottom };
}

export function drawWall(p, sites, meta, { groups, hidden, name, tag = true }) {
  const t0 = t(meta.from), t1 = t(meta.last), now = t(meta.now);
  const n = Math.max(2, Math.round((t1 - t0) / HOUR) + 1);
  const times = Array.from({ length: n }, (_, i) => t0 + i * HOUR);
  const xFmt = t1 - t0 > 30 * HOUR ? f.day : f.hm;
  const xl = [times[0], times[Math.floor((n - 1) / 2)], times[n - 1]].map(xFmt);
  const groupOf = (type) => groups.find((g) => g[3].includes(type));

  const cells = sites.map((s, k) => {
    const vals = new Array(n).fill(null);
    for (const [a, v] of s.points ?? []) {
      const i = Math.round((t(a) - t0) / HOUR);
      if (i >= 0 && i < n) vals[i] = v;
    }
    const [lo, hi] = f.extent(vals, 0, 0);
    // Capacité absente (SALEUX, Ridens-de-Dieppe) : échelle sur le maximum de la fenêtre, sans trait ni pourcentage.
    const cap = s.capacity > 0 ? s.capacity : null;
    const scale = Math.max(cap ?? 0, hi, 50);
    const top = scale * 1.08;
    const ax = axis(cap ?? scale, lo);
    const y = (v) => (100 * (top - Math.max(ax.bottom, v)) / (top - ax.bottom)).toFixed(2);
    const on = (s.outages ?? []).filter((o) => t(o.start) <= now && now < t(o.end));
    const units = new Set(on.map((o) => o.unit));
    const back = on.length ? f.extent(on.map((o) => t(o.end)))[0] : null;
    // « arrêté » seulement si la puissance disponible est connue et nulle ; inconnue = « indisponible ».
    const stopped = on.every((o) => o.available != null && o.available <= 0);
    const nU = units.size, pl = nU > 1 ? "s" : "";
    const flag = nU ? `${nU} groupe${pl} ${stopped ? `arrêté${pl}` : `indisponible${pl}`}, retour ${f.day(back)}` : "";
    return { s, k, g: groupOf(s.type), vals, cap, top, y, ax, flag, last: vals.findLast((v) => v != null) ?? null };
  });

  const path = (c) => {
    let d = "", pen = false;
    c.vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${((i / (n - 1)) * 100).toFixed(2)},${c.y(v)}`;
      pen = true;
    });
    return d;
  };

  // Légende par groupe : nombre de sites, capacité, production à l'heure affichée.
  const used = groups.filter((g) => cells.some((c) => c.g === g));
  const leg = used.map((g) => {
    const m = cells.filter((c) => c.g === g);
    const cap = m.reduce((s, c) => s + (c.cap ?? 0), 0);
    return `<div class="lp" data-g="${f.esc(g[0])}" style="--pc: var(${g[2]})"><i aria-hidden="true"></i><b>${f.esc(g[1])}</b><span>${m.length} site${m.length > 1 ? "s" : ""}, ${f.int(cap)} MW</span><span class="gv"></span></div>`;
  }).join("");

  const html = cells.map((c) => {
    const { s, ax, y } = c;
    // Un trait trop près de la capacité (moins de 13 % de la hauteur) est omis : libellés lisibles.
    const ticks = c.cap ? [...ax.ticks.filter((v) => v <= 0 || (c.cap - v) / (c.top - ax.bottom) >= 0.13), c.cap] : ax.ticks;
    const d = path(c);
    const full = c.vals.every((v) => v != null);
    const kind = kindOf(s.type);
    const unitList = (s.units ?? []).map((u) => `${siteName(u.name)}${u.capacity ? ` ${f.int(u.capacity)} MW` : ""}`).join(", ");
    return `<div class="cell" data-k="${c.k}" title="${f.esc(siteName(s.site))}, ${f.esc(kind[0])}${unitList ? ` : ${f.esc(unitList)}` : ""}" style="--pc: var(${kind[1]})">
  <div class="ch"><b>${f.esc(name(s.site))}</b>${tag ? `<span class="tag">${f.esc(kind[0])}</span>` : ""}</div>
  <div class="cv"><span class="mw">–</span><span class="un">${c.cap ? `/ ${f.int(c.cap)} MW` : "MW"}</span><span class="pct"></span></div>
  <div class="flag">${f.esc(c.flag) || "&nbsp;"}</div>
  <div class="cg">${ticks.map((v) => `<span class="yl${v === c.cap ? " pnl" : ""}" style="top:${y(v)}%">${f.int(v)}</span>`).join("")}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${ticks.map((v) => `<line class="${v === 0 ? "z" : v === c.cap ? "g" : "g h"}" x1="0" x2="100" y1="${y(v)}" y2="${y(v)}"/>`).join("")}
      ${full && d ? `<path class="pf" d="${d}V${y(0)}H0Z"/>` : ""}
      <path class="pr" d="${d}"/>
      <line class="cur" x1="0" x2="0" y1="0" y2="100" visibility="hidden"/>
    </svg></div>
  <div class="xl"><span>${xl[0]}</span><span>${xl[1]}</span><span>${xl[2]}</span></div>
</div>`;
  }).join("");

  const hiddenCap = hidden.reduce((a, s) => a + (s.capacity ?? 0), 0);
  const nopub = hidden.length
    ? `<p class="tnopub">Sans production publiée par RTE, ${hidden.length} site${hidden.length > 1 ? "s" : ""}, ${f.int(hiddenCap)} MW : ${hidden
      .map((s) => `<b>${f.esc(siteName(s.site))}</b> ${f.esc(kindOf(s.type)[0])} ${s.capacity == null ? "–" : f.int(s.capacity)} MW`).join(", ")}.</p>`
    : "";
  p.body.innerHTML = `<div class="twall${sites.length <= 6 ? " few" : ""}"><div class="wall-leg">${leg}</div><div class="wall">${html}</div></div>${nopub}`;

  for (const el of p.body.querySelectorAll(".cell")) {
    const c = cells[+el.dataset.k];
    c.mw = el.querySelector(".mw");
    c.pct = el.querySelector(".pct");
    c.cur = el.querySelector(".cur");
  }
  const grpEls = [...p.body.querySelectorAll(".lp")];

  const show = (i) => {
    const idx = i ?? n - 1;
    const x = ((idx / (n - 1)) * 100).toFixed(2);
    let gen = 0, charge = 0;
    const sums = {};
    for (const c of cells) {
      const v = i == null ? c.last : c.vals[idx];
      const charging = v != null && v < 0 && CHARGING.has(c.s.type);
      c.mw.textContent = v == null ? "–" : f.int(v);
      c.mw.classList.toggle("neg", charging);
      c.pct.textContent = v == null ? "" : charging ? "en charge" : c.cap ? `${Math.round((100 * Math.max(0, v)) / c.cap)} %` : "";
      if (i == null) c.cur.setAttribute("visibility", "hidden");
      else { c.cur.setAttribute("x1", x); c.cur.setAttribute("x2", x); c.cur.setAttribute("visibility", "visible"); }
      const g = (sums[c.g[0]] ??= { gen: 0, charge: 0 });
      if (v > 0) { gen += v; g.gen += v; } else if (charging) { charge -= v; g.charge -= v; }
    }
    for (const el of grpEls) {
      const s = sums[el.dataset.g];
      el.querySelector(".gv").innerHTML = s ? `<b>${f.int(s.gen)}</b> MW${s.charge ? `, charge ${f.int(s.charge)} MW` : ""}` : "";
    }
    p.readout.innerHTML = `${i == null ? "Dernière heure publiée" : "Curseur"} <b>${f.dateTime(times[idx])}</b> production <b>${f.int(gen)} MW</b>${charge ? `, charge des batteries <b>${f.int(charge)} MW</b>` : ""}${i == null ? " ; survoler une courbe pour remonter le temps" : ""}`;
  };
  const w = p.body.querySelector(".wall");
  w.addEventListener("pointermove", (e) => {
    const svg = e.target.closest?.(".cg svg");
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    show(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (n - 1)));
  });
  w.addEventListener("pointerleave", () => show(null));
  show(null);
}

const PAGE = 50;

export function renderOutages(p, outages, signal) {
  let scope = query().indispo === "en-cours" ? "en-cours" : "toutes";
  let term = "", limit = PAGE, data = [];
  const search = h('<input class="ctl-select" type="search" placeholder="site, groupe, motif" aria-label="Filtrer les indisponibilités">');
  const tools = h('<div class="tools"></div>');
  tools.append(search, choice("Étendue", [["toutes", "en cours et à venir"], ["en-cours", "en cours"]], scope, (v) => { scope = v; setQuery({ indispo: v === "toutes" ? null : v }); limit = PAGE; show(); }));
  p.tools.append(tools);
  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { term = search.value.trim().toLowerCase(); limit = PAGE; show(); }, 150); });
  signal.addEventListener("abort", () => clearTimeout(timer));
  const remark = (m) => {
    const r = (m.remarks || "").split(" --- ")[0].trim();
    return r === "-" ? "" : r;
  };
  const show = () => {
    let rows = scope === "en-cours" ? data.filter((m) => m.ongoing) : data;
    if (term) rows = rows.filter((m) => `${m.site} ${siteName(m.site)} ${m.unit} ${f.outageReason(m.reason)} ${kindOf(m.kind)[0]} ${m.remarks ?? ""}`.toLowerCase().includes(term));
    p.note.textContent = `${f.int(rows.length)} message${rows.length > 1 ? "s" : ""} REMIT, dernière version, du plus proche retour au plus lointain`;
    if (!rows.length) return empty(p.body, "Aucune indisponibilité pour ce filtre.");
    const shown = rows.slice(0, limit);
    const rest = rows.length - shown.length;
    p.body.innerHTML = `<div class="tbl-wrap"><table class="tbl dense"><thead><tr><th>Site</th><th>Groupe</th><th>Type</th><th>Début</th><th>Fin</th><th class="num">Durée</th><th class="num">Dispo. MW</th><th class="num">Capacité</th><th>Motif</th><th>Remarques</th></tr></thead><tbody>${shown
      .map((m) => {
        const s = t(m.start), e = t(m.end), r = remark(m);
        return `<tr${m.ongoing ? "" : ' class="muted"'}><td>${f.esc(siteName(m.site))}</td><td>${f.esc(siteName(m.unit))}</td><td>${kindTag(m.kind)}</td><td class="num">${f.dateTime(s)}</td><td class="num">${f.dateTime(e)}</td><td class="num">${f.duration(e - s)}</td><td class="num">${f.int(m.available)}</td><td class="num">${f.int(m.capacity)}</td><td>${m.type && m.type !== "PLANNED" ? '<span class="tag forced">fortuit</span> ' : ""}${f.esc(f.outageReason(m.reason))}</td><td class="wrap">${r ? `<div class="clamp" title="${f.esc(r)}">${f.esc(r)}</div>` : ""}</td></tr>`;
      })
      .join("")}</tbody></table></div>${rest > 0 ? `<div class="pb"><button class="btn" type="button">Afficher ${f.int(Math.min(rest, PAGE))} de plus (${f.int(rest)} restants)</button></div>` : ""}`;
    p.body.querySelector(".pb .btn")?.addEventListener("click", () => { limit += PAGE; show(); });
  };
  load(p.body, outages, (r) => {
    // Tri par fin (instants, les décalages +01:00 et +02:00 se mélangent), en cours d'abord à fin égale.
    data = (r.data ?? []).slice().sort((a, b) => (Date.parse(a.end) || Infinity) - (Date.parse(b.end) || Infinity) || (b.ongoing - a.ongoing));
    show();
  }, { signal, rows: 8 });
}
