// Mur des tranches : production horaire récente de chaque réacteur, à l'échelle de sa PN, avec la disponibilité
// déclarée. Curseur synchronisé : survoler une courbe affiche la même heure sur toutes les tranches.
import { t } from "./api.js";
import * as f from "./fmt.js";

const HOUR = 3600000;
const PALIERS = ["EPR", "N4", "P'4", "P4", "CP2", "CP1", "CP0"];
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

/**
 * units : tranches de nuclear/status (steps en millisecondes) ; recent : réponse de nuclear/recent.
 * order : "palier" | "site" | "production".
 */
export function wall(container, readout, { units, recent, order = "palier", backs = {} }) {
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

  const sorters = {
    palier: (a, b) => PALIERS.indexOf(a.u.palier) - PALIERS.indexOf(b.u.palier) || a.u.name.localeCompare(b.u.name, "fr", { numeric: true }),
    site: (a, b) => a.u.name.localeCompare(b.u.name, "fr", { numeric: true }),
    production: (a, b) => (b.last ?? -1e9) / b.u.capacity - (a.last ?? -1e9) / a.u.capacity,
  };
  cells.sort(sorters[order] ?? sorters.palier);

  const groups = order === "palier" ? PALIERS.filter((p) => cells.some((c) => c.u.palier === p)) : [null];
  let html = "";
  for (const g of groups) {
    const members = cells.filter((c) => g == null || c.u.palier === g);
    if (g) {
      const pn = members.reduce((s, c) => s + c.u.capacity, 0);
      html += `<div class="grp" data-g="${f.esc(g)}"><b>${f.esc(g)}</b><span>${members.length} tranche${members.length > 1 ? "s" : ""}</span><span>PN ${f.int(pn)} MW</span><span class="gv"></span><span class="gp"></span></div>`;
    }
    for (const c of members) {
      const u = c.u;
      const back = backs[u.code];
      const flag = u.state === "off" ? `arrêt${back ? `, retour ${f.day(back)}` : ""}` : u.state === "reduced" ? `réduite à ${f.int(u.available)}${back ? `, ${f.day(back)}` : ""}` : "";
      c.key = u.code;
      html += `<a class="cell${(c.last ?? 0) <= 20 ? " off" : ""}" href="/next/nucleaire/${u.code}" data-k="${u.code}" title="${f.esc(f.unitName(u.name))}">
  <div class="ch"><b>${u.code}</b>${order === "palier" ? "" : `<span class="tag">${f.esc(u.palier ?? "")}</span>`}<span class="pn">PN ${f.int(u.capacity)}</span></div>
  <div class="cv"><span class="mw">${c.last == null ? "–" : f.int(c.last)}</span><span class="un">MW</span><span class="pct">${c.last == null ? "" : `${Math.round((100 * c.last) / u.capacity)} %`}</span></div>
  <div class="flag">${flag || "&nbsp;"}</div>
  <div class="cg"><span class="yt">${f.int(u.capacity)}</span><span class="yb">0</span>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <line class="g" x1="0" x2="100" y1="${y(u.capacity, u.capacity)}" y2="${y(u.capacity, u.capacity)}"/>
      <line class="g h" x1="0" x2="100" y1="${y(u.capacity / 2, u.capacity)}" y2="${y(u.capacity / 2, u.capacity)}"/>
      <line class="g" x1="0" x2="100" y1="100" y2="100"/>
      <path class="pf" d="${path(c.vals, n, u.capacity)}${c.vals.some((v) => v != null) ? "V100H0Z" : ""}"/>
      <path class="pr" d="${path(c.vals, n, u.capacity)}"/>
      <path class="av" d="${path(c.av, n, u.capacity)}"/>
      <line class="cur" x1="0" x2="0" y1="0" y2="100" visibility="hidden"/>
    </svg></div>
  <div class="xl"><span>${xl[0]}</span><span>${xl[1]}</span><span>${xl[2]}</span></div>
</a>`;
    }
  }
  container.innerHTML = `<div class="wall">${html}</div>`;

  // Les aires de remplissage ne doivent pas se refermer sur une série vide ou trouée : on garde la ligne seule
  // quand il manque des heures.
  container.querySelectorAll(".cell").forEach((el, i) => {
    const c = cells.find((x) => x.key === el.dataset.k);
    c.el = el;
    c.mw = el.querySelector(".mw");
    c.pct = el.querySelector(".pct");
    c.cur = el.querySelector(".cur");
    if (c.vals.some((v) => v == null)) el.querySelector(".pf").remove();
  });
  const grpEls = [...container.querySelectorAll(".grp")];

  const show = (i) => {
    const idx = i ?? n - 1;
    const x = ((idx / (n - 1)) * 100).toFixed(2);
    let fleet = 0;
    const sums = {};
    for (const c of cells) {
      const v = i == null ? c.last : c.vals[idx];
      c.mw.textContent = v == null ? "–" : f.int(v);
      c.pct.textContent = v == null ? "" : `${Math.round((100 * v) / c.u.capacity)} %`;
      c.el.classList.toggle("off", (v ?? 0) <= 20);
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
      el.querySelector(".gv").innerHTML = s ? `produit <b>${f.int(s.mw)}</b> MW` : "";
      el.querySelector(".gp").textContent = s ? `${Math.round((100 * s.mw) / s.pn)} %` : "";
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
