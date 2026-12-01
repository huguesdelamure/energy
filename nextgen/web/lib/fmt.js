// Formats français : espace fine insécable pour les milliers, virgule décimale, heure de Paris.
const TZ = "Europe/Paris";
const nf0 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dDM = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const dDMY = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const dHM = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dMon = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, month: "short" });
const dMonY = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, month: "short", year: "2-digit" });

const ok = (n) => n != null && Number.isFinite(n);
const okDate = (t) => t != null && t !== "" && Number.isFinite(new Date(t).getTime());
export const int = (n) => (ok(n) ? nf0.format(Math.round(n)) : "–");
export const dec1 = (n) => (ok(n) ? nf1.format(n) : "–");
export const pct = (x) => (ok(x) ? nf1.format(x * 100) : "–");
export const gw = (mw) => (ok(mw) ? nf1.format(mw / 1000) : "–");
// Dates : une date invalide (paramètre d'URL mal formé, valeur absente) s'affiche « – » au lieu de lever.
export const day = (t) => (okDate(t) ? dDM.format(new Date(t)) : "–");
// Jour et mois, avec l'année si ce n'est pas l'année en cours.
export const dayYear = (t) => (parisDay(t).slice(0, 4) === parisDay().slice(0, 4) ? day(t) : date(t));
export const date = (t) => (okDate(t) ? dDMY.format(new Date(t)) : "–");
export const hm = (t) => (okDate(t) ? dHM.format(new Date(t)) : "–");
export const dateTime = (t) => (okDate(t) ? `${dDMY.format(new Date(t))} ${dHM.format(new Date(t))}` : "–");
export const month = (t) => (okDate(t) ? dMon.format(new Date(t)) : "–");
export const monthYear = (t) => (okDate(t) ? dMonY.format(new Date(t)) : "–");
export const validDate = okDate;

// Heure de Paris, quel que soit le fuseau du navigateur.
export const DAY = 86400000;
const dParts = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
// Décalage de Paris par rapport à UTC (ms) à l'instant t.
export function parisOffset(t) {
  const p = Object.fromEntries(dParts.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}
// Jour civil de Paris « AAAA-MM-JJ » contenant l'instant t (défaut : maintenant).
export const parisDay = (t = Date.now()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(t));
// Instant de minuit à Paris pour un jour « AAAA-MM-JJ » (ou le jour contenant l'instant t).
export function parisMidnight(d) {
  const s = typeof d === "string" ? d : parisDay(d);
  const utc = Date.parse(`${s}T00:00:00Z`);
  return utc - parisOffset(utc - parisOffset(utc));
}
// Bornes d'un tableau sans étaler (Math.min(...a) déborde la pile au-delà de ~100 000 valeurs) ; null ignorés.
export function extent(values, lo = Infinity, hi = -Infinity) {
  for (const v of values) {
    if (v == null || !Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 1];
}

// Durée lisible : minutes, heures, puis jours.
export const duration = (ms) => {
  if (!(ms >= 0)) return "–";
  if (ms < 3600000) return `${Math.round(ms / 60000)} min`;
  if (ms < 2 * 86400000) return `${Math.round(ms / 3600000)} h`;
  return `${Math.round(ms / 86400000)} j`;
};
export const days = (ms) => `${Math.round(ms / 86400000)} j`;

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Libellés REMIT
export const outageReason = (r) =>
  ({
    COMPLEMENTARY_INFORMATION: "information complémentaire",
    FORESEEN_MAINTENANCE: "maintenance prévue",
    FAILURE: "avarie",
    OTHER: "autre",
    EXTERNAL_EVENT: "événement extérieur",
    ENVIRONMENTAL_CONSTRAINTS: "contrainte environnementale",
  })[r] ?? (r ? r.toLowerCase().replaceAll("_", " ") : "");
// Motif d'un arrêt nucléaire : tiré des remarques (« information complémentaire » ne dit rien), sinon du motif REMIT.
export function outageShort(reason, remarks, type) {
  const r = (remarks || "").toLowerCase();
  if (/grève|mouvement social|strike/.test(r)) return "grève";
  if (/économie de combustible|fuel saving/.test(r)) return "économie de combustible";
  if (/modulation/.test(r)) return "modulation";
  if (/environnement|environmental/.test(r)) return "contrainte environnementale";
  if (/prolongation de campagne|stretch/.test(r)) return "prolongation de campagne";
  if (/paliers en cours|currently ramping/.test(r)) return "remontée par paliers";
  if (type && type !== "PLANNED") return "avarie";
  if (/^\W*(essai|test)/.test(r)) return "essai";
  return { FORESEEN_MAINTENANCE: "maintenance", FAILURE: "avarie", COMPLEMENTARY_INFORMATION: "arrêt ou baisse programmés", SHUTDOWN: "arrêt définitif" }[reason] ?? outageReason(reason);
}
// Type d'arrêt déduit par l'API de la durée annoncée (REMIT ne le publie pas).
export const OUTAGE_KINDS = { ASR: "simple rechargement", VP: "visite partielle", VD: "visite décennale", VC: "visite complète" };
// Les visites décennales portent leur rang : VD4.
export const kindName = (k) => (/^VD\d/.test(k) ? `${k.slice(2)}e visite décennale` : OUTAGE_KINDS[k]);
export const outageKind = (o) =>
  o?.kind ? `<span class="tag" title="type déduit de la durée annoncée un an avant le début : ${int(o.planned_days)} j${/^VD\d/.test(o.kind) ? ", rang déduit de l’âge au premier couplage" : ""}">${kindName(o.kind)}</span>` : "";
export const unitName = (n) => n.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).replace(/^St /, "Saint-");

// Aire sous une ligne SVG, fermée sur la base y0 segment par segment : une heure absente laisse un trou.
export const areaPath = (d, y0) => d.replace(/M([\d.]+),[^M]*/g, (seg, x) => `${seg}V${y0}H${x}Z`);
