// Fiche d'une tranche : production, disponibilité annoncée, messages REMIT.
import { get, t } from "../lib/api.js";
import { timeChart } from "../lib/chart.js";
import * as f from "../lib/fmt.js";
import { choice, freeRange, empty, h, kpis, load, panel, query, setQuery } from "../lib/ui.js";

const DAY = 86400000;

const PERIODS = [["3m", "3 mois", 92], ["1a", "1 an", 365], ["5a", "5 ans", 5 * 365], ["tout", "depuis 2015", null]];

// Plage libre (?du=&au=) : courbe production et disponibilité, messages REMIT.
export const FREE_RANGE = true;

export async function render(app, { args: [code], signal }) {
  code = code.toUpperCase();
  document.title = `${code}, parc nucléaire, energy`;
  const q = query();
  let period = PERIODS.find((p) => p[0] === q.periode) ? q.periode : "1a";
  let allVersions = q.versions === "toutes";
  let showAll = false;
  // Date d'état REMIT de la courbe de disponibilité (variable « unav » du dashboard Unit availability).
  let etat = (/^\d{4}-\d{2}-\d{2}$/.test(q.etat || "") && f.validDate(q.etat)) ? q.etat : "";
  const today = f.parisDay();

  const head = h(`<div class="title"><a class="crumb" href="/nucleaire">Parc nucléaire</a><h1>${code}</h1><p></p></div>`);
  const kpiSlot = h("<div></div>");
  const ch = panel({
    title: "Production et disponibilité",
    note: "MW",
    legend: '<span><i class="sw parea"></i>Production</span><span><i class="sw a1"></i>Disponibilité, dernière version REMIT</span><span><i class="sw dash"></i>Installée</span>',
  });
  const msgs = panel({ title: "Messages REMIT", note: "", readout: false });
  const vis = panel({ title: "Arrêts programmés par type", note: "type déduit de la durée annoncée, messages REMIT depuis 2015", readout: false });
  const date = h(`<label class="asof">état au <input class="ctl-select" type="date" min="2015-01-01" max="${today}" value="${etat || today}" aria-label="Date d’état REMIT"></label>`);
  date.querySelector("input").addEventListener("change", (e) => {
    etat = e.target.value && e.target.value < today ? e.target.value : "";
    setQuery({ etat: etat || null });
    draw();
  });
  const chTools = h('<div class="tools"></div>');
  chTools.append(date, choice("Période", PERIODS.map(([v, l]) => [v, l]), period, (v) => { period = v; setQuery({ periode: v }); draw(); }));
  ch.tools.append(chTools);
  msgs.tools.append(choice("Versions", [["derniere", "dernière version"], ["toutes", "toutes les versions"]], allVersions ? "toutes" : "derniere", (v) => {
    allVersions = v === "toutes";
    setQuery({ versions: allVersions ? "toutes" : null });
    draw();
  }));
  const grid = h('<div class="grid one"></div>');
  grid.append(ch.el, vis.el, msgs.el);
  app.append(head, kpiSlot, grid);

  // Dernier et prochain arrêt de chaque type (rang de la visite décennale compris).
  const FAMILIES = [["ASR", "simple rechargement"], ["VP", "visite partielle"], ["VD", "visite décennale"], ["VC", "visite complète"]];
  load(vis.body, () => get("nuclear/visits", { unit: code }, signal), (r) => {
    const now = Date.now();
    const all = r.data.map((v) => ({ ...v, s: t(v.start), e: t(v.end) }));
    if (!all.length) return empty(vis.body, "Aucun arrêt programmé typé depuis 2015.");
    const ago = (ms) => (ms < 365 * DAY ? f.days(ms) : `${(ms / (365.25 * DAY)).toFixed(1).replace(".", ",")} ans`);
    const span = (v) => `du ${f.date(v.s)} au ${f.date(v.e)}${v.kind.startsWith("VD") ? `, ${v.kind.slice(2)}e` : ""}`;
    const rows = FAMILIES.map(([k, label]) => {
      const fam = all.filter((v) => v.kind.startsWith(k));
      if (!fam.length && k === "VC") return "";
      const past = fam.filter((v) => v.s <= now).at(-1);
      const next = fam.find((v) => v.s > now);
      return `<tr><td>${label}</td><td class="num">${past ? `${span(past)}${past.e > now ? " (en cours)" : ""}` : "–"}</td><td class="num">${past ? f.days(past.e - past.s) : ""}</td><td class="num">${past && past.e <= now ? ago(now - past.e) : ""}</td><td class="num">${next ? span(next) : "–"}</td><td class="num">${next ? f.days(next.e - next.s) : ""}</td></tr>`;
    }).join("");
    vis.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Type</th><th class="num">Dernier</th><th class="num">Durée</th><th class="num">Il y a</th><th class="num">Prochain annoncé</th><th class="num">Durée</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }, { signal, rows: 3 });

  function draw() {
    const now = Date.now();
    const days = PERIODS.find((p) => p[0] === period)[2];
    const fr = freeRange();
    const from = fr?.from ?? (days ? new Date(now - days * DAY) : new Date("2015-01-01T00:00:00Z"));
    const to = fr?.to ?? new Date(now + 120 * DAY);
    const res = get("nuclear/unit", { unit: code, from: from.toISOString(), to: to.toISOString(), as_of: etat || null }, signal);

    load(ch.body, () => res, (r) => {
      const { unit: u, generation, availability } = r.data;
      head.querySelector("p").textContent = `${f.unitName(u.name)}, palier ${u.palier ?? "?"}, PN ${f.int(u.capacity)} MW${u.in_service_until ? `, hors service depuis le ${f.date(u.in_service_until)}` : ""}`;
      const gen = generation.map(([a, v, lo, hi]) => [t(a), v, lo, hi]);
      const av = availability.map(([a, v]) => [t(a), v]);
      const past = gen.filter((p) => p[1] != null);
      const mean = past.length ? past.reduce((s, p) => s + p[1], 0) / past.length : null;
      const offDays = r.meta.step === "day" ? past.filter((p) => p[3] < 20).length : Math.round(past.filter((p) => p[1] < 20).length / 24);
      const avNow = av.length ? av.filter(([a]) => a <= now).at(-1)?.[1] ?? u.capacity : u.capacity;
      const back = av.find(([a, v]) => a > now && v >= u.capacity - 1 && avNow < u.capacity - 1);
      // Début de la baisse ou de l'arrêt en cours, s'il est dans la période affichée.
      const full = av.findLastIndex(([a, v]) => a <= now && v >= u.capacity - 1);
      const start = avNow < u.capacity - 1 && full >= 0 ? av[full + 1]?.[0] : null;
      kpiSlot.replaceChildren(kpis([
        { label: "PN", value: f.int(u.capacity), unit: "MW", sub: `palier ${u.palier ?? "?"}` },
        ...(u.first_grid ? [{ label: "Âge", value: f.dec1(((u.in_service_until ? t(u.in_service_until) : now) - Date.parse(u.first_grid)) / (365.25 * DAY)), unit: "ans", sub: `couplée le ${f.date(Date.parse(u.first_grid))}${u.in_service_until ? ", à l’arrêt" : ""}` }] : []),
        { label: "Disponible", value: f.int(avNow), unit: "MW", sub: avNow >= u.capacity - 1 ? "pleine puissance" : avNow > 0 ? "puissance réduite" : "à l’arrêt", hot: avNow < u.capacity - 1 },
        { label: "Retour annoncé", value: back ? f.dayYear(back[0]) : "–", sub: back ? `dans ${f.days(back[0] - now)}${start ? `, ${avNow > 0 ? "baisse" : "arrêt"} depuis le ${f.dayYear(start)}` : ""}` : avNow < u.capacity - 1 ? "non publié" : "en service" },
        { label: "Kp sur la période", value: f.pct(mean != null ? mean / u.capacity : null), unit: "%", sub: `moyenne ${f.int(mean)} MW` },
        { label: "Jours sans production", value: f.int(offDays), unit: "j", sub: "sous 20 MW" },
      ]));
      if (!past.length && !av.length) return empty(ch.body, "Aucune donnée sur la période.");
      ch.body.innerHTML = '<div class="pb chart"></div>';
      const daily = r.meta.step === "day";
      // Cause au survol : message (dernière version) qui donne la plus faible disponibilité sur l'heure ou le jour.
      const last = new Map();
      for (const m of r.data.outages) if (!(last.get(m.identifier)?.version >= m.version)) last.set(m.identifier, m);
      const msgsLast = [...last.values()].filter((m) => m.status !== "DISMISSED").map((m) => ({ ...m, s: Date.parse(m.start_date), e: Date.parse(m.end_date) }));
      const cause = (x) => {
        const x1 = x + (daily ? DAY : 3600000);
        const m = msgsLast.filter((o) => o.s < x1 && o.e > x && o.available < u.capacity - 1).sort((a, b) => a.available - b.available)[0];
        if (!m) return "";
        const what = m.kind ? f.kindName(m.kind) : f.outageShort(m.reason, m.remarks, m.type);
        return `${m.type !== "PLANNED" ? '<span class="tag forced">fortuit</span> ' : ""}${f.esc(what)}, du ${f.dayYear(m.s)} au ${f.dayYear(m.e)}`;
      };
      timeChart(ch.body.firstChild, {
        x0: from.getTime(), x1: to.getTime(), now, height: 260, yMax: u.capacity * 1.12, yFmt: f.int, refs: [{ v: u.capacity }],
        band: daily ? { points: past.map(([a, , lo, hi]) => [a, lo, hi]) } : null,
        series: [
          { points: gen.map(([a, v]) => [a, v]), cls: "parea", label: daily ? "production moy." : "production", fmt: (v) => `${f.int(v)} MW` },
          { points: av, step: true, cls: "a1", label: etat ? `disponible, connu le ${f.date(Date.parse(etat))}` : "disponible", fmt: (v) => `${f.int(v)} MW` },
        ],
        readout: ch.readout, note: cause, tFmt: daily ? f.date : f.dateTime, ariaLabel: `Production et disponibilité de ${code}`,
      });
      ch.note.textContent = daily ? "MW, moyenne journalière et plage min-max" : "MW, pas horaire";
    }, { signal });

    load(msgs.body, () => res, (r) => {
      let rows = r.data.outages;
      if (!allVersions) {
        const seen = new Set();
        rows = rows.filter((m) => !seen.has(m.identifier) && seen.add(m.identifier));
      }
      rows = rows.slice().sort((a, b) => Date.parse(b.start_date) - Date.parse(a.start_date));
      msgs.note.textContent = `${rows.length} message${rows.length > 1 ? "s" : ""} sur la période`;
      if (!rows.length) return empty(msgs.body, "Aucun message REMIT sur la période.");
      const shown = showAll ? rows : rows.slice(0, 25);
      msgs.body.innerHTML = `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Début</th><th>Fin</th><th class="num">Durée</th><th class="num">Dispo. MW</th><th>Type</th><th>Motif</th><th>Publié</th><th class="num">Version</th><th>État</th><th>Remarques</th></tr></thead><tbody>${shown
        .map((m) => {
          const s = Date.parse(m.start_date), e = Date.parse(m.end_date);
          const forced = m.type !== "PLANNED";
          return `<tr${m.status !== "ACTIVE" ? ' class="muted"' : ""}><td class="num">${f.dateTime(s)}</td><td class="num">${f.dateTime(e)}</td><td class="num">${f.duration(e - s)}</td><td class="num">${f.int(m.available)}</td><td>${forced ? '<span class="tag forced">fortuit</span>' : "prog."}</td><td>${f.outageKind(m) || f.esc(f.outageShort(m.reason, m.remarks, m.type))}</td><td class="num">${f.date(m.publication)}</td><td class="num">${m.version}</td><td>${{ ACTIVE: "actif", INACTIVE: "inactif", DISMISSED: "annulé" }[m.status] ?? f.esc(m.status)}</td><td class="wrap">${f.esc((m.remarks || "").split("--------")[0].trim())}</td></tr>`;
        })
        .join("")}</tbody></table></div>${shown.length < rows.length ? `<div class="pb"><button class="btn" type="button">Afficher les ${rows.length} messages</button></div>` : ""}`;
      msgs.body.querySelector(".pb .btn")?.addEventListener("click", () => { showAll = true; draw(); });
    }, { signal, rows: 6 });
  }
  draw();
}
