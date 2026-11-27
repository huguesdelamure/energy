// Parc nucléaire : état des tranches, matrice J-60..J+120, disponibilité annoncée, production, retours.
import { get, t } from "../lib/api.js";
import { matrix, timeChart } from "../lib/chart.js";
import { wall as drawWall } from "../lib/wall.js";
import * as f from "../lib/fmt.js";
import { choice, empty, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;

export async function render(app, { signal }) {
  document.title = "Parc nucléaire, energy";
  const head = h('<div class="title"><h1>Parc nucléaire</h1><p>chargement…</p></div>');
  const kpiSlot = h('<div class="kpis" aria-busy="true"><div class="kpi"><small>&nbsp;</small><span class="v skel" style="width:8ch">&nbsp;</span><span class="s">&nbsp;</span></div></div>');

  const mx = panel({
    title: "Disponibilité par tranche",
    note: "J−60 à J+120, dernière version de chaque message REMIT",
    legend: '<span><i class="sw on"></i>Pleine puissance</span><span><i class="sw reduced"></i>Réduite</span><span><i class="sw off"></i>Arrêt programmé</span><span><i class="sw forced"></i>Arrêt fortuit</span><span>À droite du trait : annoncé</span>',
  });
  const av = panel({ title: "Puissance disponible", note: "GW, pointillé : installé", legend: '<span><i class="sw area"></i>Disponible, réalisé puis annoncé</span>' });
  const pr = panel({ title: "Production, 12 mois", note: "GW, moyenne journalière" });
  const rt = panel({ title: "Retours prévus", note: "fin d’indisponibilité annoncée", readout: false });

  const wall = panel({
    title: "Production par tranche",
    note: "MW, échelle de 0 à la PN de chaque tranche",
    legend: '<span><i class="sw line"></i>Production horaire</span><span><i class="sw a1dash"></i>Disponibilité déclarée (REMIT)</span><span><i class="sw off"></i>Moins de 20 MW</span><span>PN : puissance nette déclarée à RTE</span>',
  });
  const vintages = panel({ title: "Prévisions successives", note: "disponibilité annoncée à plusieurs dates, et production réalisée", legend: "" });
  const grid = h('<div class="grid"></div>');
  const col = h('<div class="col"></div>');
  col.append(av.el, pr.el, rt.el);
  grid.append(mx.el, col);
  const yearlyP = panel({ title: "Par année", note: "moyenne journalière, GW" });
  const grid2 = h('<div class="grid even"></div>');
  grid2.append(vintages.el, yearlyP.el);
  const wallGrid = h('<div class="grid one"></div>');
  wallGrid.append(wall.el);
  app.append(head, kpiSlot, wallGrid, grid, grid2);

  const status = get("nuclear/status", {}, signal);
  const opts = { signal };
  const ctx = (res) => ({ s: res.data.summary, now: t(res.meta.now), win: res.meta.window.map(t) });

  load(mx.body, () => status, (res) => {
    const { units } = res.data;
    const { s, now, win: [w0, w1] } = ctx(res);
    const fresh = document.getElementById("fresh");
    if (s.last_hour) fresh.innerHTML = `RTE <b>${f.dateTime(s.last_hour)}</b>`;
    head.querySelector("p").textContent = `${s.units} tranches, ${f.int(s.capacity)} MW installés`;

    const kp = s.mw_last != null ? s.mw_last / s.capacity : null;
    kpiSlot.replaceWith(kpis([
      { label: "Disponible", value: f.int(s.available), unit: "MW", sub: `${f.pct(s.available / s.capacity)} % de l’installé` },
      { label: `Production ${s.last_hour ? f.hm(s.last_hour) : ""}`, value: f.int(s.mw_last), unit: "MW", sub: `Kp ${f.pct(kp)} %` },
      { label: "En marche", value: s.running ?? "–", unit: `/ ${s.units}`, sub: `plus de 20 MW à ${s.last_hour ? f.hm(s.last_hour) : "–"}` },
      { label: "Kp 30 jours", value: f.pct(s.kp_30d), unit: "%", sub: "moyenne journalière" },
      { label: "À l’arrêt", value: s.off, unit: `/ ${s.units}`, sub: `dont ${s.off_forced} fortuit${s.off_forced > 1 ? "s" : ""}`, hot: s.off > 0 },
      { label: "Puissance réduite", value: s.reduced, unit: `/ ${s.units}`, sub: "remontée, limitation" },
      { label: "Indisponible", value: f.int(s.capacity - s.available), unit: "MW", sub: "arrêts et réductions", hot: true },
      { label: "Retours sous 7 j", value: `+${f.int(s.back_7d_mw)}`, unit: "MW", sub: "selon REMIT" },
      { label: "Disponible à J+30", value: f.int(s.available_30d), unit: "MW", sub: `au ${f.day(now + 30 * DAY)}, annoncé` },
    ]));

    // Matrice : tranches groupées par site, ordre alphabétique des sites.
    const rows = units
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }))
      .map((u) => ({
        code: u.code, site: u.site, href: `/next/nucleaire/${u.code}`, cap: u.capacity, hot: u.state !== "on",
        title: `${f.unitName(u.name)}, ${f.int(u.capacity)} MW, ${u.state === "on" ? "en service" : u.state === "off" ? "à l’arrêt" : "puissance réduite"}`,
        steps: u.steps.map(([a, b, v, forced]) => [t(a), t(b), v, forced]),
      }));
    mx.readout.innerHTML = "Survoler une tranche pour lire sa disponibilité ; cliquer pour sa fiche.";
    mx.body.innerHTML = '<div class="pb chart"></div>';
    matrix(mx.body.firstChild, { rows, x0: w0, x1: w1, now, readout: mx.readout });
  }, opts);

  renderWall(wall, status, signal);

  load(av.body, () => status, (res) => {
    const { s, now, win: [w0, w1] } = ctx(res);
    av.body.innerHTML = '<div class="pb chart"></div>';
    timeChart(av.body.firstChild, {
      x0: w0, x1: w1, now, yMax: 70000, height: 170, refs: [{ v: s.capacity }],
      series: [{ points: res.data.availability.map(([a, v]) => [t(a), v]), cls: "area", step: true, label: "disponible", fmt: (v) => `${f.int(v)} MW` }],
      readout: av.readout, tFmt: f.date, ariaLabel: "Puissance nucléaire disponible",
    });
  }, opts);

  load(pr.body, () => status, (res) => {
    const { s, now } = ctx(res);
    const p = res.data.production.map(([a, v]) => [t(a), v]);
    if (!p.length) return empty(pr.body, "Pas de production publiée sur la période.");
    pr.body.innerHTML = '<div class="pb chart"></div>';
    timeChart(pr.body.firstChild, {
      x0: p[0][0], x1: p.at(-1)[0] + DAY, yMax: 70000, height: 130, refs: [{ v: s.capacity }],
      series: [{ points: p, label: "production", fmt: (v) => `${f.int(v)} MW, Kp ${f.pct(v / s.capacity)} %` }],
      readout: pr.readout, tFmt: f.date, ariaLabel: "Production nucléaire moyenne journalière",
    });
  }, opts);

  load(rt.body, () => status, (res) => {
    const { now } = ctx(res);
    const back = res.data.units.filter((u) => u.outage).sort((a, b) => (Date.parse(a.outage.back) || Infinity) - (Date.parse(b.outage.back) || Infinity));
    if (!back.length) return empty(rt.body, "Aucune indisponibilité en cours.");
    rt.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="num">Retour</th><th>Tranche</th><th class="num">MW</th><th>Type</th><th>Motif</th><th class="num">Dans</th></tr></thead><tbody>${back
      .map((u) => {
        const b = u.outage.back ? t(u.outage.back) : null;
        return `<tr><td class="num">${b ? f.day(b) : "–"}</td><td><a href="/next/nucleaire/${u.code}">${u.code}</a></td><td class="num">${f.int(u.capacity - u.available)}</td><td>${u.outage.forced ? '<span class="tag forced">fortuit</span>' : "prog."}</td><td>${f.esc(f.outageShort(u.outage.reason, u.outage.remarks))}</td><td class="num">${b ? f.days(b - now) : "–"}</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
  }, { ...opts, rows: 8 });

  renderVintages(vintages, signal);
  renderYearly(yearlyP, signal);
}

// Années superposées par jour de l'année : année en cours, précédente, moyenne et plage des autres.
function renderYearly(p, signal) {
  const REF = Date.UTC(2000, 0, 1);
  const x = (doy) => REF + (doy - 1) * DAY;
  let what = query().annee === "production" ? "production" : "available";
  p.tools.append(choice("Grandeur", [["available", "disponibilité"], ["production", "production"]], what, (v) => {
    what = v;
    setQuery({ annee: v === "production" ? v : null });
    draw();
  }));
  const res = get("nuclear/yearly", {}, signal);
  const draw = () => load(p.body, () => res, (r) => {
    const col = what === "available" ? 1 : 3;
    const years = r.data.filter((y) => y.days.some((d) => d[col] != null));
    if (!years.length) return empty(p.body, "Agrégat pas encore calculé.");
    const cur = new Date().getFullYear();
    const pick = (y) => years.find((v) => v.year === y)?.days.filter((d) => d[col] != null).map((d) => [x(d[0]), d[col]]) ?? [];
    const others = years.filter((y) => y.year < cur - 1);
    const byDoy = new Map();
    for (const y of others) for (const d of y.days) if (d[col] != null) (byDoy.get(d[0]) ?? byDoy.set(d[0], []).get(d[0])).push(d[col]);
    const doys = [...byDoy.keys()].sort((a, b) => a - b);
    const band = doys.map((d) => [x(d), Math.min(...byDoy.get(d)), Math.max(...byDoy.get(d))]);
    const mean = doys.map((d) => [x(d), byDoy.get(d).reduce((a, b) => a + b, 0) / byDoy.get(d).length]);
    const span = others.length ? `${others[0].year}–${others.at(-1).year}` : "";
    const series = [
      { points: mean, cls: "a3", label: `moy. ${span}`, fmt: f.int },
      { points: pick(cur - 1), cls: "a2", label: String(cur - 1), fmt: f.int },
      { points: pick(cur), cls: "a1", label: String(cur), fmt: f.int },
    ];
    if (what === "available" && years.some((y) => y.year === cur + 1)) series.push({ points: pick(cur + 1), cls: "s2", label: `${cur + 1} annoncé`, fmt: f.int });
    p.el.querySelector(".legend")?.remove();
    p.el.append(h(`<div class="legend"><span><i class="sw a1"></i>${cur}</span><span><i class="sw a2"></i>${cur - 1}</span><span><i class="sw a3"></i>moyenne ${span}</span><span><i class="sw band"></i>plage ${span}</span>${series.length > 3 ? `<span><i class="sw line2"></i>${cur + 1}, annoncé</span>` : ""}</div>`));
    p.body.innerHTML = '<div class="pb chart"></div>';
    timeChart(p.body.firstChild, {
      x0: REF, x1: REF + 366 * DAY, yMax: 70000, height: 220, band: { points: band }, series,
      readout: p.readout, tFmt: f.day, ariaLabel: "Disponibilité ou production nucléaire par année",
    });
  }, { signal });
  draw();
}

// Disponibilité annoncée à plusieurs dates passées, sur un an glissant et six mois à venir, plus la production.
function renderVintages(p, signal) {
  const LAGS = { "30j": [0, 30, 90], "1a": [0, 90, 180, 365] };
  const q = query();
  let lag = LAGS[q.recul] ? q.recul : "30j";
  const tools = choice("Dates comparées", [["30j", "auj., J−30, J−90"], ["1a", "auj., J−90, J−180, J−365"]], lag, (v) => {
    lag = v;
    setQuery({ recul: v });
    draw();
  });
  p.tools.append(tools);
  const draw = () => {
    const now = Date.now();
    const x0 = now - 365 * DAY, x1 = now + 182 * DAY;
    const asOf = LAGS[lag].map((d) => new Date(now - d * DAY).toISOString());
    const cls = ["a1", "a2", "a3", "a3"];
    return load(p.body, () => Promise.all([
      get("nuclear/availability", { from: new Date(x0).toISOString(), to: new Date(x1).toISOString(), as_of: asOf.join(",") }, signal),
      get("nuclear/production", { from: new Date(x0).toISOString(), to: new Date(now).toISOString() }, signal),
    ]), ([avail, prod]) => {
      const series = avail.data.map((s, i) => ({
        points: s.points.map(([a, v]) => [t(a), v]), step: true, cls: cls[i],
        label: i ? `annoncé le ${f.day(s.as_of)}` : "annoncé auj.", fmt: f.int,
      }));
      series.unshift({ points: prod.data.map(([a, v]) => [t(a), v]), cls: "parea", label: "produit", fmt: f.int });
      p.el.querySelector(".legend")?.remove();
      p.el.append(h(`<div class="legend">${avail.data
        .map((s, i) => `<span><i class="sw ${["a1", "a2", "a3", "a3"][i]}"></i>${i ? `annoncé le ${f.date(s.as_of)}` : "annoncé aujourd’hui"}</span>`)
        .join("")}<span><i class="sw parea"></i>production réalisée</span></div>`));
      p.body.innerHTML = '<div class="pb chart"></div>';
      timeChart(p.body.firstChild, { x0, x1, now, yMax: 70000, height: 220, series, readout: p.readout, tFmt: f.date, ariaLabel: "Prévisions successives de disponibilité nucléaire" });
    }, { signal });
  };
  draw();
}

// Mur des tranches : fenêtre 24 h, 72 h ou 7 jours ; tri par palier, site ou taux de production.
function renderWall(p, status, signal) {
  const q = query();
  let hours = ["24", "72", "168"].includes(q.mur) ? q.mur : "24";
  let order = ["palier", "site", "production"].includes(q.tri) ? q.tri : "palier";
  const tools = h('<div class="tools"></div>');
  tools.append(
    choice("Tri", [["palier", "par palier"], ["site", "par site"], ["production", "par production"]], order, (v) => { order = v; setQuery({ tri: v === "palier" ? null : v }); draw(); }),
    choice("Fenêtre", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ mur: v === "24" ? null : v }); draw(); }),
  );
  p.tools.append(tools);
  const draw = () => load(p.body, () => Promise.all([status, get("nuclear/recent", { hours }, signal)]), ([st, rec]) => {
    if (!rec.data.last) return empty(p.body, "Aucune production publiée ces trois derniers jours.");
    const units = st.data.units.map((u) => ({ ...u, steps: u.steps.map(([a, b, v]) => [t(a), t(b), v]) }));
    const backs = Object.fromEntries(st.data.units.filter((u) => u.outage?.back).map((u) => [u.code, t(u.outage.back)]));
    p.body.innerHTML = '<div class="wall-wrap"></div>';
    drawWall(p.body.firstChild, p.readout, { units, recent: rec.data, order, backs });
  }, { signal, rows: 6 });
  draw();
}
