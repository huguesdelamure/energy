// Parc nucléaire : état des tranches, matrice J-60..J+120, disponibilité annoncée, production, retours.
import { get, t } from "../lib/api.js";
import { matrix, timeChart } from "../lib/chart.js";
import { wall as drawWall } from "../lib/wall.js";
import * as f from "../lib/fmt.js";
import { freeRange, choice, empty, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;


// Plage libre (?du=&au=) : matrice de disponibilité et prévisions successives ; le mur et les compteurs restent sur
// l'état actuel.
export const FREE_RANGE = true;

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
  rt.el.classList.add("returns");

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
  const cumP = panel({ title: "Cumul annuel", note: "TWh cumulés depuis le 1er janvier" });
  const remit = panel({ title: "Messages REMIT du parc", note: "", readout: false });
  const grid2 = h('<div class="grid even"></div>');
  grid2.append(vintages.el, yearlyP.el);
  const wallGrid = h('<div class="grid one"></div>');
  wallGrid.append(wall.el);
  const cumGrid = h('<div class="grid one"></div>');
  cumGrid.append(cumP.el);
  const grid3 = h('<div class="grid one"></div>');
  grid3.append(remit.el);
  app.append(head, kpiSlot, wallGrid, grid, cumGrid, grid2, grid3);

  const status = get("nuclear/status", {}, signal);
  const yearly = get("nuclear/yearly", {}, signal);
  const opts = { signal };
  const ctx = (res) => ({ s: res.data.summary, now: t(res.meta.now), win: res.meta.window.map(t) });

  status.then((res) => {
    const { s, now } = ctx(res);
    const fresh = document.getElementById("fresh");
    if (s.last_hour) fresh.innerHTML = `RTE <b>${f.dateTime(s.last_hour)}</b>`;
    head.querySelector("p").textContent = `${s.units} tranches, ${f.int(s.capacity)} MW installés`;

    const kp = s.mw_last != null ? s.mw_last / s.capacity : null;
    const items = [
      { label: "Disponible", value: f.int(s.available), unit: "MW", sub: `${f.pct(s.available / s.capacity)} % de l’installé` },
      { label: `Production ${s.last_hour ? f.hm(s.last_hour) : ""}`, value: f.int(s.mw_last), unit: "MW", sub: `Kp ${f.pct(kp)} %` },
      { label: "En marche", value: s.running ?? "–", unit: `/ ${s.units}`, sub: `plus de 20 MW à ${s.last_hour ? f.hm(s.last_hour) : "–"}` },
      { label: "Kp 30 jours", value: f.pct(s.kp_30d), unit: "%", sub: "moyenne journalière" },
      { label: "À l’arrêt", value: s.off, unit: `/ ${s.units}`, sub: `dont ${s.off_forced} fortuit${s.off_forced > 1 ? "s" : ""}`, hot: s.off > 0 },
      { label: "Puissance réduite", value: s.reduced, unit: `/ ${s.units}`, sub: "remontée, limitation" },
      { label: "Indisponible", value: f.int(s.capacity - s.available), unit: "MW", sub: "arrêts et réductions", hot: true },
      { label: "Retours sous 7 j", value: `+${f.int(s.back_7d_mw)}`, unit: "MW", sub: "selon REMIT" },
      { label: "Disponible à J+30", value: f.int(s.available_30d), unit: "MW", sub: `au ${f.day(now + 30 * DAY)}, annoncé` },
    ];
    let tiles = kpis(items);
    kpiSlot.replaceWith(tiles);
    // Ajouté à l'arrivée du cumul, sans retarder les autres compteurs.
    yearly.then((r) => {
      const c = cumulative(r.data);
      if (!c) return;
      const diff = c.ref ? (c.last[4] - c.ref[4]) / c.ref[4] : null;
      items.splice(2, 0, { label: `Production cumulée ${c.year}`, value: f.dec1(c.last[4]), unit: "TWh", sub: diff == null ? "depuis le 1er janvier" : `${diff >= 0 ? "+" : "−"}${f.pct(Math.abs(diff))} % par rapport à ${c.year - 1} à date` });
      const next = kpis(items);
      tiles.replaceWith(next);
      tiles = next;
    }).catch(() => {});
  }).catch(() => {});

  renderMatrix(mx, status, signal);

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
        return `<tr><td class="num">${b ? f.day(b) : "–"}</td><td><a href="/nucleaire/${f.esc(u.code)}">${f.esc(u.code)}</a></td><td class="num">${f.int(u.capacity - u.available)}</td><td>${u.outage.forced ? '<span class="tag forced">fortuit</span>' : "prog."}</td><td>${f.outageKind(u.outage) || f.esc(f.outageShort(u.outage.reason, u.outage.remarks, u.outage.type))}</td><td class="num">${b ? f.days(b - now) : "–"}</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
  }, { ...opts, rows: 8 });

  renderVintages(vintages, signal);
  renderYearly(yearlyP, yearly, signal);
  renderCumulative(cumP, yearly, signal);
  renderRemit(remit, signal);
}

const WINDOWS = { court: "J−60 à J+120", long: "−1 an à +6 mois" };

// Matrice : fenêtre J-60..J+120 ou -1 an..+6 mois (celle du dashboard Grafana), et date d'état REMIT : les messages
// connus à la fin de ce jour (variable « update » du dashboard Availability timeline).
function renderMatrix(mx, status, signal) {
  const q = query();
  let win = WINDOWS[q.fenetre] ? q.fenetre : "court";
  let etat = (/^\d{4}-\d{2}-\d{2}$/.test(q.etat || "") && f.validDate(q.etat)) ? q.etat : "";
  const today = f.parisDay();
  const date = h(`<label class="asof">état au <input class="ctl-select" type="date" min="2015-01-01" max="${today}" value="${etat || today}" aria-label="Date d’état REMIT"></label>`);
  const tools = h('<div class="tools"></div>');
  tools.append(date, choice("Fenêtre", Object.entries(WINDOWS), win, (v) => { win = v; setQuery({ fenetre: v === "court" ? null : v }); draw(); }));
  mx.tools.append(tools);
  date.querySelector("input").addEventListener("change", (e) => {
    const v = e.target.value;
    etat = v && v < today ? v : "";
    setQuery({ etat: etat || null });
    draw();
  });
  const draw = () => {
    const fr = freeRange(); // période libre de l'URL : prioritaire sur la fenêtre choisie
    const req = win === "court" && !etat && !fr ? status : get("nuclear/status", { fenetre: win === "court" ? null : win, as_of: etat || null, du: fr?.du, au: fr?.au }, signal);
    load(mx.body, () => req, (res) => {
      const units = res.data.units;
      const now = t(res.meta.now), [w0, w1] = res.meta.window.map(t);
      mx.note.textContent = `${fr ? `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}` : WINDOWS[win]}, dernière version de chaque message REMIT ${etat ? `connue le ${f.date(Date.parse(etat))}` : "à ce jour"}`;
      const rows = units
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name, "fr", { numeric: true }))
        .map((u) => ({
          code: u.code, site: u.site, href: `/nucleaire/${u.code}`, cap: u.capacity, hot: u.state !== "on",
          title: `${f.unitName(u.name)}, ${f.int(u.capacity)} MW, ${u.state === "on" ? "en service" : u.state === "off" ? "à l’arrêt" : "puissance réduite"}`,
          steps: u.steps.map(([a, b, v, forced]) => [t(a), t(b), v, forced]),
        }));
      mx.readout.innerHTML = "Survoler une tranche pour lire sa disponibilité ; cliquer pour sa fiche.";
      mx.body.innerHTML = '<div class="pb chart"></div>';
      matrix(mx.body.firstChild, { rows, x0: w0, x1: w1, now, readout: mx.readout });
    }, { signal });
  };
  draw();
}

// Tous les messages REMIT du parc recouvrant la fenêtre (table « Unavailabilities » du dashboard Availability
// timeline) : filtre texte, dernière version ou toutes, état.
function renderRemit(p, signal) {
  const q = query();
  let versions = q.remit === "toutes" ? "toutes" : "derniere";
  let etat = ["actifs", "tous"].includes(q.remit_etat) ? q.remit_etat : "tous";
  let term = "";
  let limit = 50;
  const search = h('<input class="ctl-select" type="search" placeholder="tranche, motif, identifiant" aria-label="Filtrer les messages">');
  const tools = h('<div class="tools"></div>');
  tools.append(
    search,
    choice("Versions", [["derniere", "dernière version"], ["toutes", "toutes"]], versions, (v) => { versions = v; setQuery({ remit: v === "toutes" ? v : null }); limit = 50; show(); }),
    choice("État", [["tous", "tous"], ["actifs", "actifs"]], etat, (v) => { etat = v; setQuery({ remit_etat: v === "tous" ? null : v }); limit = 50; show(); }),
  );
  p.tools.append(tools);
  let data = [];
  const now = Date.now();
  const fr = freeRange(); // période libre : messages REMIT qui la recoupent
  const req = get("nuclear/outages", { from: (fr?.from ?? new Date(now - 365 * DAY)).toISOString(), to: (fr?.to ?? new Date(now + 183 * DAY)).toISOString() }, signal);
  let timer = null;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { term = search.value.trim().toLowerCase(); limit = 50; show(); }, 150); });
  const show = () => {
    let rows = data;
    if (versions === "derniere") {
      const seen = new Set();
      rows = rows.filter((m) => !seen.has(m.identifier) && seen.add(m.identifier));
    }
    if (etat === "actifs") rows = rows.filter((m) => m.status === "ACTIVE");
    if (term) rows = rows.filter((m) => `${m.unit} ${m.code} ${m.identifier} ${f.outageShort(m.reason, m.remarks, m.type)} ${m.kind ? `${m.kind} ${f.OUTAGE_KINDS[m.kind]}` : ""} ${m.remarks ?? ""}`.toLowerCase().includes(term));
    p.note.textContent = `${fr ? `du ${f.date(fr.from)} au ${f.date(fr.to - DAY)}` : "−1 an à +6 mois"}, ${f.int(rows.length)} message${rows.length > 1 ? "s" : ""}, du plus récemment publié au plus ancien`;
    if (!rows.length) return empty(p.body, "Aucun message pour ce filtre.");
    const shown = rows.slice(0, limit);
    p.body.innerHTML = `<div class="tbl-wrap"><table class="tbl dense"><thead><tr><th>Tranche</th><th>Publié</th><th>Début</th><th>Fin</th><th class="num">Durée</th><th class="num">Dispo. MW</th><th class="num">PN</th><th>Type</th><th>Motif</th><th class="num">Version</th><th>État</th><th>Remarques</th></tr></thead><tbody>${shown
      .map((m) => {
        const s = t(m.start), e = t(m.end);
        return `<tr${m.status !== "ACTIVE" ? ' class="muted"' : ""}><td>${m.code ? `<a href="/nucleaire/${f.esc(m.code)}">${f.esc(m.code)}</a>` : f.esc(m.unit)}</td><td class="num">${f.dateTime(t(m.update))}</td><td class="num">${f.dateTime(s)}</td><td class="num">${f.dateTime(e)}</td><td class="num">${f.duration(e - s)}</td><td class="num">${f.int(m.available)}</td><td class="num">${f.int(m.capacity)}</td><td>${m.type !== "PLANNED" ? '<span class="tag forced">fortuit</span>' : "prog."}</td><td>${f.outageKind(m) || f.esc(f.outageShort(m.reason, m.remarks, m.type))}</td><td class="num">${f.int(m.version)}</td><td>${{ ACTIVE: "actif", INACTIVE: "inactif", DISMISSED: "annulé" }[m.status] ?? f.esc(m.status)}</td><td class="wrap">${((r) => `<div class="clamp" title="${f.esc(r)}">${f.esc(r)}</div>`)((m.remarks || "").split("--------")[0].trim())}</td></tr>`;
      })
      .join("")}</tbody></table></div>${shown.length < rows.length ? `<div class="pb"><button class="btn" type="button">Afficher ${f.int(Math.min(rows.length - shown.length, 200))} de plus (${f.int(rows.length - shown.length)} restants)</button></div>` : ""}`;
    p.body.querySelector(".pb .btn")?.addEventListener("click", () => { limit += 200; show(); });
  };
  load(p.body, () => req, (r) => { data = r.data; show(); }, { signal, rows: 8 });
}

// Années superposées par jour de l'année : année en cours, précédente, moyenne et plage des autres.
function renderYearly(p, res, signal) {
  const REF = Date.UTC(2000, 0, 1);
  const x = (doy) => REF + (doy - 1) * DAY;
  let what = query().annee === "production" ? "production" : "available";
  p.tools.append(choice("Grandeur", [["available", "disponibilité"], ["production", "production"]], what, (v) => {
    what = v;
    setQuery({ annee: v === "production" ? v : null });
    draw();
  }));
  const draw = () => load(p.body, () => res, (r) => {
    const col = what === "available" ? 1 : 3;
    const years = r.data.filter((y) => y.days.some((d) => d[col] != null));
    if (!years.length) return empty(p.body, "Agrégat pas encore calculé.");
    const cur = +f.parisDay().slice(0, 4);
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

// Dernier cumul de l'année en cours, et celui de l'année précédente au même jour de l'année.
function cumulative(data) {
  const year = data.findLast((y) => y.days.some((d) => d[4] != null))?.year;
  if (!year) return null;
  const last = data.find((y) => y.year === year).days.findLast((d) => d[4] != null);
  const ref = data.find((y) => y.year === year - 1)?.days.find((d) => d[0] === last[0] && d[4] != null);
  return { year, last, ref };
}

function renderCumulative(p, res, signal) {
  load(p.body, () => res, (r) => {
    const c = cumulative(r.data);
    if (!c) return empty(p.body, "Cumul annuel pas encore calculé.");
    const base = f.parisMidnight(`${c.year}-01-01`);
    const years = r.data.filter((y) => y.days.some((d) => d[4] != null));
    const first = years[0].year;
    const series = years.map((y, i) => ({
      label: String(y.year),
      color: y.year === c.year ? "var(--color-ink)" : `color-mix(in oklch, var(--ord-hi) ${Math.round((100 * i) / Math.max(1, years.length - 2))}%, var(--ord-lo))`,
      cls: y.year === c.year ? "s1 thick" : "s1",
      fmt: f.dec1,
      points: y.days.filter((d) => d[4] != null).map((d) => [base + (d[0] - 1) * DAY, d[4]]),
    }));
    p.note.textContent = `TWh cumulés depuis le 1er janvier, ${first}–${c.year}, données RTE`;
    p.el.append(h(`<div class="legend"><span><i class="sw ln" style="--c: var(--color-ink)"></i>${c.year}</span><span><i class="sw" style="background: linear-gradient(90deg, var(--ord-lo), var(--ord-hi))"></i>${first} à ${c.year - 1}, du plus ancien (atténué) au plus récent</span></div>`));
    p.body.innerHTML = '<div class="pb chart"></div>';
    timeChart(p.body.firstChild, {
      x0: base, x1: base + 366 * DAY, height: 260, yFmt: f.int, series, readout: p.readout, tFmt: f.day,
      idle: `${c.year} au ${f.day(base + (c.last[0] - 1) * DAY)} <b>${f.dec1(c.last[4])} TWh</b>${c.ref ? ` ; ${c.year - 1} à la même date <b>${f.dec1(c.ref[4])} TWh</b>` : ""}`,
      ariaLabel: "Production nucléaire cumulée depuis le 1er janvier, par année",
    });
  }, { signal });
}

// Disponibilité annoncée à plusieurs dates passées, sur un an glissant et six mois à venir, plus la production.
// Écarts prédéfinis, ou dates libres comme la variable multiple « update » du dashboard Aggregated availability.
function renderVintages(p, signal) {
  const LAGS = { "30j": [0, 30, 90], "1a": [0, 90, 180, 365] };
  const q = query();
  let lag = LAGS[q.recul] ? q.recul : "30j";
  let dates = (q.dates || "").split(",").filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && f.validDate(d)).slice(0, 5);
  const today = f.parisDay();
  const add = h(`<label class="asof">ajouter <input class="ctl-select" type="date" min="2015-01-01" max="${today}" aria-label="Ajouter une date d’état"></label>`);
  const chips = h('<span class="vchips"></span>');
  const tools = h('<div class="tools"></div>');
  tools.append(choice("Dates comparées", [["30j", "auj., J−30, J−90"], ["1a", "auj., J−90, J−180, J−365"]], lag, (v) => {
    lag = v;
    dates = [];
    setQuery({ recul: v, dates: null });
    draw();
  }), add, chips);
  p.tools.append(tools);
  add.querySelector("input").addEventListener("change", (e) => {
    const v = e.target.value;
    e.target.value = "";
    if (!v || dates.includes(v) || dates.length >= 5) return;
    dates = [...dates, v].sort().reverse();
    setQuery({ dates: dates.join(",") });
    draw();
  });
  chips.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-d]");
    if (!b) return;
    dates = dates.filter((d) => d !== b.dataset.d);
    setQuery({ dates: dates.join(",") || null });
    draw();
  });
  const draw = () => {
    const now = Date.now();
    const fr = freeRange();
    const x0 = fr ? fr.from.getTime() : now - 365 * DAY, x1 = fr ? fr.to.getTime() : now + 182 * DAY;
    // Dates libres : état à la fin du jour UTC choisi (comme les « update » Grafana), plus aujourd'hui.
    const asOf = dates.length
      ? [new Date(now).toISOString(), ...dates.map((d) => new Date(Date.parse(`${d}T00:00:00Z`) + DAY).toISOString())]
      : LAGS[lag].map((d) => new Date(now - d * DAY).toISOString());
    chips.innerHTML = dates.map((d) => `<button type="button" class="btn chip" data-d="${d}" aria-label="Retirer le ${f.date(Date.parse(d))}">${f.date(Date.parse(d))} ×</button>`).join("");
    const cls = ["a1", "a2", "a3", "s2", "s3", "a3"];
    return load(p.body, () => Promise.all([
      get("nuclear/availability", { from: new Date(x0).toISOString(), to: new Date(x1).toISOString(), as_of: asOf.join(",") }, signal),
      get("nuclear/production", { from: new Date(x0).toISOString(), to: new Date(Math.min(now, x1)).toISOString() }, signal),
    ]), ([avail, prod]) => {
      const label = (s, i) => (i ? `annoncé le ${f.date(dates.length ? Date.parse(s.as_of) - DAY : Date.parse(s.as_of))}` : "annoncé aujourd’hui");
      const series = avail.data.map((s, i) => ({ points: s.points.map(([a, v]) => [t(a), v]), step: true, cls: cls[i], label: label(s, i), fmt: f.int }));
      series.unshift({ points: prod.data.map(([a, v]) => [t(a), v]), cls: "parea", label: "produit", fmt: f.int });
      p.el.querySelector(".legend")?.remove();
      p.el.append(h(`<div class="legend">${avail.data
        .map((s, i) => `<span><i class="sw ${{ a1: "a1", a2: "a2", a3: "a3", s2: "line2", s3: "line3" }[cls[i]]}"></i>${label(s, i)}</span>`)
        .join("")}<span><i class="sw parea"></i>production réalisée</span></div>`));
      p.body.innerHTML = '<div class="pb chart"></div>';
      timeChart(p.body.firstChild, { x0, x1, now, yMax: 70000, height: 220, series, readout: p.readout, tFmt: f.date, ariaLabel: "Prévisions successives de disponibilité nucléaire" });
    }, { signal });
  };
  draw();
}

// Mur des tranches : fenêtre 24 h, 72 h ou 7 jours ; tri par nom ou par taux de production, palier en couleur.
function renderWall(p, status, signal) {
  const q = query();
  let hours = ["24", "72", "168"].includes(q.mur) ? q.mur : "24";
  let order = q.tri === "production" ? "production" : "nom";
  const tools = h('<div class="tools"></div>');
  tools.append(
    choice("Tri", [["nom", "par nom"], ["production", "par production"]], order, (v) => { order = v; setQuery({ tri: v === "nom" ? null : v }); draw(); }),
    choice("Fenêtre", [["24", "24 h"], ["72", "72 h"], ["168", "7 j"]], hours, (v) => { hours = v; setQuery({ mur: v === "24" ? null : v }); draw(); }),
  );
  p.tools.append(tools);
  const draw = () => load(p.body, () => Promise.all([status, get("nuclear/recent", { hours }, signal)]), ([st, rec]) => {
    if (!rec.data.last) return empty(p.body, "Aucune production publiée ces trois derniers jours.");
    const units = st.data.units.map((u) => ({ ...u, steps: u.steps.map(([a, b, v]) => [t(a), t(b), v]) }));
    const kinds = Object.fromEntries(st.data.units.filter((u) => u.outage?.kind).map((u) => [u.code, u.outage.kind]));
    const backs = Object.fromEntries(st.data.units.filter((u) => u.outage?.back).map((u) => [u.code, t(u.outage.back)]));
    p.body.innerHTML = '<div class="wall-wrap"></div>';
    drawWall(p.body.firstChild, p.readout, { units, recent: rec.data, order, backs, kinds });
  }, { signal, rows: 6 });
  draw();
}
