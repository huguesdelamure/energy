// Formats français : espace fine insécable pour les milliers, virgule décimale, heure de Paris.
const TZ = "Europe/Paris";
const nf0 = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dDM = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const dDMY = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const dHM = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const dMon = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, month: "short" });
const dMonY = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, month: "short", year: "2-digit" });

export const int = (n) => (n == null || Number.isNaN(n) ? "–" : nf0.format(Math.round(n)));
export const dec1 = (n) => (n == null || Number.isNaN(n) ? "–" : nf1.format(n));
export const pct = (x) => (x == null ? "–" : nf1.format(x * 100));
export const gw = (mw) => (mw == null ? "–" : nf1.format(mw / 1000));
export const day = (t) => dDM.format(new Date(t));
export const date = (t) => dDMY.format(new Date(t));
export const hm = (t) => dHM.format(new Date(t));
export const dateTime = (t) => `${dDMY.format(new Date(t))} ${dHM.format(new Date(t))}`;
export const month = (t) => dMon.format(new Date(t));
export const monthYear = (t) => dMonY.format(new Date(t));
export const days = (ms) => `${Math.round(ms / 86400000)} j`;

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Libellés REMIT
export const outageType = (t) => ({ PLANNED: "programmé", UNPLANNED: "fortuit", FORCED: "fortuit" })[t] ?? (t || "");
export const outageReason = (r) =>
  ({
    COMPLEMENTARY_INFORMATION: "information complémentaire",
    FORESEEN_MAINTENANCE: "maintenance prévue",
    FAILURE: "avarie",
    OTHER: "autre",
    EXTERNAL_EVENT: "événement extérieur",
    ENVIRONMENTAL_CONSTRAINTS: "contrainte environnementale",
  })[r] ?? (r ? r.toLowerCase().replaceAll("_", " ") : "");
// Motif court pour les tableaux ; « information complémentaire » ne dit rien, les remarques prennent le relais.
export function outageShort(reason, remarks) {
  const r = (remarks || "").toLowerCase();
  if (/paliers en cours|currently ramping/.test(r)) return "remontée par paliers";
  if (/prolong|extended/.test(r)) return "prolongation possible";
  return { FORESEEN_MAINTENANCE: "maintenance", FAILURE: "avarie", COMPLEMENTARY_INFORMATION: "arrêt programmé" }[reason] ?? outageReason(reason);
}
export const unitName = (n) => n.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()).replace(/^St /, "Saint-");
