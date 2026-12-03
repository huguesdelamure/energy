// Mur des tranches : production horaire récente de chaque réacteur, à l'échelle de sa PN, avec la disponibilité
// déclarée. Curseur synchronisé : survoler une courbe affiche la même heure sur toutes les tranches.
import { t } from "./api.js";
import * as f from "./fmt.js";

const HOUR = 3600000;
const PALIERS = ["EPR", "N4", "P'4", "P4", "CP2", "CP1", "CP0"];
// Couleur de chaque palier : tokens --palier-* (tokens.css) ; distinctes de l'ambre des arrêts.
const PCLASS = { EPR: "epr", N4: "n4", "P'4": "p4p", P4: "p4", CP2: "cp2", CP1: "cp1", CP0: "cp0" };
const pvar = (p) => (PCLASS[p] ? `var(--palier-${PCLASS[p]})` : "var(--color-series)");
// Graduations verticales en MW : multiples ronds de 100 (pas choisi pour 4 traits au plus sous la PN), plus la PN.
// Un multiple trop proche de la PN est omis pour que les libellés ne se chevauchent pas.
function ticks(pn) {
  const step = [100, 200, 300, 400, 500, 1000].find((s) => pn / s <= 4) ?? 1000;
  const out = [];
  for (let v = 0; v < pn * 0.88; v += step) out.push(v);
  return [...out, pn];
}
const TOP = 1.08; // marge haute : l'échelle va de 0 à 108 % de la PN

// Disponibilité déclarée d'une tranche à l'instant x, depuis ses paliers d'indisponibilité.
function availAt(u, x) {
  let v = u.capacity;
  for (const [a, b, mw] of u.steps) if (a <= x && x < b && mw < v) v = mw;
  return v;
}

const y = (v, pn) => (100 * (1 - Math.max(0, v) / (TOP * pn))).toFixed(2);

function path(values, n, pn) {
  let d = "", pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    d += `${pen ? "L" : "M"}${((i / (n - 1)) * 100).toFixed(2)},${y(v, pn)}`;
    pen = true;
  });
  return d;
}

// Couleur de la carte : rouge sous 1 MW, orange sous 90 % de la PN.
const level = (mw, pn) => (mw == null ? "" : mw < 1 ? "stop" : mw < 0.9 * pn ? "low" : "");

/**
 * units : tranches de nuclear/status (steps en millisecondes) ; recent : réponse de nuclear/recent.
 * order : "nom" | "production". Le palier est indiqué par la couleur et l'étiquette de chaque tranche.
 */
export function wall(container, readout, { units, recent, order = "nom", backs = {}, since = {}, kinds = {}, forced = {} }) {
  const t0 = t(recent.from), t1 = t(recent.last);
  const n = Math.round((t1 - t0) / HOUR) + 1;
  const times = Array.from({ length: n }, (_, i) => t0 + i * HOUR);
  const span = t1 - t0;
  const xFmt = span > 30 * HOUR ? f.day : f.hm;
  const xl = [times[0], times[Math.floor((n - 1) / 2)], times[n - 1]].map(xFmt);

  const cells = units.map((u) => {
    const vals = new Array(n).fill(null);
    for (const [a, v] of recent.units[u.eic] ?? []) {
      const i = Math.round((t(a) - t0) / HOUR);
      if (i >= 0 && i < n) vals[i] = v;
    }
    const av = times.map((x) => availAt(u, x));
    const last = vals.findLast((v) => v != null) ?? null;
    return { u, vals, av, last };
  });

  const byName = (a, b) => a.u.name.localeCompare(b.u.name, "fr", { numeric: true });
  const sorters = {
    nom: byName,
    production: (a, b) => (b.last ?? -1e9) / b.u.capacity - (a.last ?? -1e9) / a.u.capacity || byName(a, b),
  };
  cells.sort(sorters[order] ?? sorters.nom);

  // Légende des paliers : couleur, nombre de tranches, PN, production à l'heure affichée.
  const paliers = PALIERS.filter((p) => cells.some((c) => c.u.palier === p));
  let leg = "";
  for (const g of paliers) {
    const members = cells.filter((c) => c.u.palier === g);
    const pn = members.reduce((s, c) => s + c.u.capacity, 0);
    leg += `<div class="lp" data-g="${f.esc(g)}" style="--pc:${pvar(g)}"><i aria-hidden="true"></i><b>${f.esc(g)}</b><span>${members.length} tranche${members.length > 1 ? "s" : ""}, PN ${f.int(pn)} MW</span><span class="gv"></span></div>`;
  }
  let html = "";
  {
    for (const c of cells) {
      const u = c.u;
      const back = backs[u.code];
      const isForced = forced[u.code];
      const what = u.state === "off" ? (isForced ? "arrêt fortuit" : f.kindName(kinds[u.code]) ?? "arrêt")
        : u.state === "reduced" ? (u.outage?.ramp ? (back ? `remontée jusqu’au ${f.dayYear(back)}` : "remontée par paliers") : isForced ? `baisse fortuite, ${f.int(u.available)} MW` : `réduite à ${f.int(u.available)} MW`) : "";
      const from = since[u.code];
      const ramp = u.state === "reduced" && u.outage?.ramp;
      const when = ramp ? `palier ${f.int(u.available)} MW${u.outage.ramp_next ? ` → ${f.int(u.outage.ramp_next)} MW` : ""}`
        : from && back ? `du ${f.dayYear(from)} au ${f.dayYear(back)}` : from ? `depuis le ${f.dayYear(from)}` : back ? `retour ${f.dayYear(back)}` : "";
      // Arrêt annoncé sous 7 jours : seul, ou sous la baisse en cours.
      const ns = u.next_stop;
      const soon = ns ? `arrêt prévu ${f.day(t(ns.start))} ${f.hm(t(ns.start))}` : "";
      const then = !ns ? "" : ns.kind ? `${f.kindName(ns.kind)}${ns.back ? `, ${f.days(t(ns.back) - t(ns.start))}` : ""}` : ns.back ? `jusqu’au ${f.dayYear(t(ns.back))}` : "";
      const flag = what ? `${what}<br>${soon || when}` : soon && `${soon}<br>${then}`;
      c.key = u.code;
      html += `<a class="cell ${level(c.last, u.capacity)}" href="/nucleaire/${f.esc(u.code)}" data-k="${f.esc(u.code)}" title="${f.esc(f.unitName(u.name))}, palier ${f.esc(u.palier ?? "?")}${ramp ? `
Remontée par paliers après arrêt : ${f.int(u.available)} MW déclarés${u.outage.ramp_next ? `, prochain palier ${f.int(u.outage.ramp_next)} MW` : ""}${back ? `, pleine puissance le ${f.dayYear(back)}` : ""}` : ""}" style="--pc:${pvar(u.palier)}">
  <div class="ch"><b>${f.esc(u.code)}</b><span class="tag">${f.esc(u.palier ?? "")}</span><span class="pn">PN ${f.int(u.capacity)}</span></div>
  <div class="cv"><span class="mw">${c.last == null ? "–" : f.int(c.last)}</span><span class="un">MW</span><span class="pct">${c.last == null ? "" : `${f.int((100 * c.last) / u.capacity)} %`}</span></div>
  <div class="flag two">${flag || "&nbsp;"}</div>
  <div class="cg">${ticks(u.capacity).map((v) => `<span class="yl${v === u.capacity ? " pnl" : ""}" style="top:${y(v, u.capacity)}%">${f.int(v)}</span>`).join("")}
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${ticks(u.capacity).map((v) => `<line class="g${v === 0 || v === u.capacity ? "" : " h"}" x1="0" x2="100" y1="${y(v, u.capacity)}" y2="${y(v, u.capacity)}"/>`).join("")}
      <path class="pf" d="${f.areaPath(path(c.vals, n, u.capacity), 100)}"/>
      <path class="pr" d="${path(c.vals, n, u.capacity)}"/>
      <path class="av" d="${path(c.av, n, u.capacity)}"/>
      <line class="cur" x1="0" x2="0" y1="0" y2="100" visibility="hidden"/>
    </svg></div>
  <div class="xl"><span>${xl[0]}</span><span>${xl[1]}</span><span>${xl[2]}</span></div>
</a>`;
    }
  }
  container.innerHTML = `<div class="wall-leg">${leg}</div><div class="wall">${html}</div>`;

  container.querySelectorAll(".cell").forEach((el, i) => {
    const c = cells.find((x) => x.key === el.dataset.k);
    c.el = el;
    c.mw = el.querySelector(".mw");
    c.pct = el.querySelector(".pct");
    c.cur = el.querySelector(".cur");
  });
  const grpEls = [...container.querySelectorAll(".lp")];

  const show = (i) => {
    const idx = i ?? n - 1;
    const x = ((idx / (n - 1)) * 100).toFixed(2);
    let fleet = 0;
    const sums = {};
    for (const c of cells) {
      const v = i == null ? c.last : c.vals[idx];
      c.mw.textContent = v == null ? "–" : f.int(v);
      c.pct.textContent = v == null ? "" : `${Math.round((100 * v) / c.u.capacity)} %`;
      const lv = level(v, c.u.capacity);
      c.el.classList.toggle("stop", lv === "stop");
      c.el.classList.toggle("low", lv === "low");
      if (i == null) c.cur.setAttribute("visibility", "hidden");
      else { c.cur.setAttribute("x1", x); c.cur.setAttribute("x2", x); c.cur.setAttribute("visibility", "visible"); }
      fleet += v ?? 0;
      const g = c.u.palier;
      sums[g] = sums[g] ?? { mw: 0, pn: 0 };
      sums[g].mw += v ?? 0;
      sums[g].pn += c.u.capacity;
    }
    for (const el of grpEls) {
      const s = sums[el.dataset.g];
      el.querySelector(".gv").innerHTML = s ? `<b>${f.int(s.mw)}</b> MW, ${Math.round((100 * s.mw) / s.pn)} %` : "";
    }
    const pn = cells.reduce((s, c) => s + c.u.capacity, 0);
    readout.innerHTML = `${i == null ? "Dernière heure publiée" : "Curseur"} <b>${f.dateTime(times[idx])}</b> parc <b>${f.int(fleet)} MW</b>, ${f.pct(fleet / pn)} % de la PN${i == null ? " ; survoler une courbe pour remonter le temps" : ""}`;
  };

  const w = container.querySelector(".wall");
  w.addEventListener("pointermove", (e) => {
    const svg = e.target.closest?.(".cg svg");
    if (!svg) return;
    const r = svg.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    show(Math.round(frac * (n - 1)));
  });
  w.addEventListener("pointerleave", () => show(null));
  show(null);
}
