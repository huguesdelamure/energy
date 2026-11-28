// Aires empilées par filière (pas horaire), stockage sous zéro, consommation en trait pointillé.
// La légende à droite sert de lecture : valeurs de la dernière heure, ou de l'heure survolée.
import { lin, responsive, svgEl, timeTicks, yTicks } from "./chart.js";
import * as f from "./fmt.js";

/**
 * data : réponse de europe/mix (times ISO, families [{key, label, values}], storage, load).
 * Une heure où une famille manque est un trou pour tout l'empilement : on n'empile pas sur du vide.
 */
export function stackChart(container, legend, data, { height = 300 } = {}) {
  const times = data.times.map((x) => Date.parse(x));
  const n = times.length;
  const fams = data.families;
  const storage = data.storage;
  const loadv = data.load;
  // Libellé d'un pas selon la résolution renvoyée par l'API.
  const stepLabel = {
    hour: ["Dernière heure", f.dateTime], day: ["Dernier jour", f.date],
    week: ["Dernière semaine", (x) => `du ${f.date(x)}`], month: ["Dernier mois", f.monthYear],
  }[data.step] ?? ["Dernière heure", f.dateTime];
  const ok = times.map((_, i) => fams.every((fm) => fm.values[i] != null));
  const tops = times.map((_, i) => (ok[i] ? fams.reduce((s, fm) => s + fm.values[i], 0) : null));
  const hi = Math.max(1, ...tops.filter((v) => v != null), ...loadv.filter((v) => v != null)) * 1.04;
  const lo = storage ? Math.min(0, ...storage) * 1.1 : 0;
  const big = hi >= 5000;
  const yFmt = (v) => (big ? f.int(v / 1000) : f.int(v));
  const x0 = times[0], x1 = times[n - 1];
  const pad = { l: 38, r: 8, t: 8, b: 18 };

  // Coordonnées : bandes empilées [bas, haut] par famille et par heure.
  const bands = fams.map(() => new Array(n));
  times.forEach((_, i) => {
    if (!ok[i]) return;
    let acc = 0;
    fams.forEach((fm, k) => { bands[k][i] = [acc, (acc += fm.values[i])]; });
  });

  // Trace une aire entre deux bords, coupée aux trous.
  const area = (sx, sy, lower, upper) => {
    let d = "", run = [];
    const flush = () => {
      if (run.length > 1) {
        d += `M${run.map((i) => `${sx(times[i]).toFixed(1)},${sy(upper(i)).toFixed(1)}`).join("L")}`;
        d += `L${run.slice().reverse().map((i) => `${sx(times[i]).toFixed(1)},${sy(lower(i)).toFixed(1)}`).join("L")}Z`;
      }
      run = [];
    };
    for (let i = 0; i < n; i++) (upper(i) == null ? flush() : run.push(i));
    flush();
    return d;
  };

  const rows = [...fams].reverse();
  legend.innerHTML = `<div class="t"></div><table><thead><tr><td></td><td class="n">MW</td><td class="p">part</td></tr></thead><tbody>${rows
    .map((fm) => `<tr class="fuel-${fm.key}"><td><i class="sw"></i> ${f.esc(fm.label)}</td><td class="n"></td><td class="p"></td></tr>`)
    .join("")}${storage ? '<tr class="fuel-stockage"><td><i class="sw"></i> Pompage, stockage</td><td class="n"></td><td class="p"></td></tr>' : ""}
    <tr class="sep tot"><td>Production</td><td class="n"></td><td class="p"></td></tr>
    <tr class="ld"><td><i class="sw ld"></i> Consommation</td><td class="n"></td><td class="p"></td></tr></tbody></table>`;
  const cells = [...legend.querySelectorAll("tbody tr")].map((tr) => [tr.querySelector(".n"), tr.querySelector(".p")]);
  const lastOk = ok.lastIndexOf(true);

  const show = (i) => {
    const idx = i ?? lastOk;
    legend.querySelector(".t").innerHTML = `${i == null ? stepLabel[0] : "Curseur"} <b>${stepLabel[1](times[idx])}</b>`;
    const total = tops[idx];
    let r = 0;
    for (const fm of rows) {
      const v = fm.values[idx];
      cells[r][0].textContent = v == null ? "–" : f.int(v);
      cells[r][1].textContent = v == null || !total ? "" : `${f.pct(v / total)}`;
      r++;
    }
    if (storage) { cells[r][0].textContent = f.int(storage[idx]); cells[r][1].textContent = ""; r++; }
    cells[r][0].textContent = f.int(total); cells[r][1].textContent = ""; r++;
    cells[r][0].textContent = f.int(loadv[idx]);
    cells[r][1].textContent = "";
  };
  show(null);

  return responsive(container, (w) => {
    const sx = lin(x0, x1, pad.l, w - pad.r);
    const sy = lin(lo, hi, height - pad.b, pad.t);
    const svg = svgEl("svg", { viewBox: `0 0 ${w} ${height}`, width: w, height, role: "img", "aria-label": `Production par filière, ${data.name}` });
    for (const v of yTicks(lo, hi, 5)) {
      svg.append(svgEl("line", { class: "grid-l", x1: pad.l, x2: w - pad.r, y1: sy(v), y2: sy(v) }));
      const tx = svgEl("text", { class: "ytick", x: pad.l - 6, y: sy(v) + 3.5 });
      tx.textContent = yFmt(v);
      svg.append(tx);
    }
    const u = svgEl("text", { class: "unit", x: 2, y: pad.t + 3 });
    u.textContent = big ? "GW" : "MW";
    svg.append(u);
    for (const [t, label] of timeTicks(x0, x1, w - pad.l)) {
      const tx = svgEl("text", { x: sx(t) + 3, y: height - 4 });
      tx.textContent = label;
      svg.append(svgEl("line", { class: "grid-l", x1: sx(t), x2: sx(t), y1: height - pad.b, y2: height - pad.b + 4 }), tx);
    }
    const sparse = (w - pad.l - pad.r) / n >= 3; // liseré entre bandes seulement s'il reste de la place
    fams.forEach((fm, k) => {
      svg.append(svgEl("path", { class: `stk fuel-${fm.key}${sparse ? "" : " flat"}`, d: area(sx, sy, (i) => bands[k][i]?.[0], (i) => bands[k][i]?.[1]) }));
    });
    if (storage) svg.append(svgEl("path", { class: "stk fuel-stockage", d: area(sx, sy, () => 0, (i) => storage[i]) }));
    if (lo < 0) svg.append(svgEl("line", { class: "zero", x1: pad.l, x2: w - pad.r, y1: sy(0), y2: sy(0) }));
    let d = "", pen = false;
    loadv.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += `${pen ? "L" : "M"}${sx(times[i]).toFixed(1)},${sy(v).toFixed(1)}`;
      pen = true;
    });
    if (d) svg.append(svgEl("path", { class: "load", d }));

    const cursor = svgEl("line", { class: "cursor", y1: pad.t, y2: height - pad.b, visibility: "hidden" });
    const hit = svgEl("rect", { x: pad.l, y: 0, width: w - pad.l - pad.r, height: height - pad.b, fill: "transparent" });
    svg.append(cursor, hit);
    hit.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const frac = ((e.clientX - r.left) * (w / r.width) - pad.l) / (w - pad.l - pad.r);
      const i = Math.min(n - 1, Math.max(0, Math.round(frac * (n - 1))));
      cursor.setAttribute("x1", sx(times[i]));
      cursor.setAttribute("x2", sx(times[i]));
      cursor.setAttribute("visibility", "visible");
      show(i);
    });
    hit.addEventListener("pointerleave", () => { cursor.setAttribute("visibility", "hidden"); show(null); });
    return svg;
  });
}
