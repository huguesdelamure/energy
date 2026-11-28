// Routage côté client sous /next/ : chaque page est un module chargé à la demande.
import { empty, freeRangeControl, h } from "./lib/ui.js";

const ROUTES = [
  [/^\/next\/?$/, "nucleaire"],
  [/^\/next\/nucleaire\/?$/, "nucleaire"],
  [/^\/next\/nucleaire\/([A-Z]{3}\d)\/?$/i, "tranche"],
  [/^\/next\/hydraulique\/?$/, "hydraulique"],
  [/^\/next\/thermique\/?$/, "thermique"],
  [/^\/next\/unites\/?$/, "unites"],
  [/^\/next\/europe\/?$/, "europe"],
  [/^\/next\/prix\/?$/, "prix"],
  [/^\/next\/echanges\/?$/, "echanges"],
  [/^\/next\/eolien-solaire\/?$/, "eolien-solaire"],
  [/^\/next\/monde\/?$/, "monde"],
  [/^\/next\/cartes\/?$/, "cartes"],
];
const READY = new Set(["nucleaire", "tranche", "hydraulique", "thermique", "unites", "europe", "prix", "echanges", "monde", "eolien-solaire", "cartes"]);

const app = document.getElementById("app");
let controller = null;
let cleanup = null; // fonction renvoyée par le render de la page affichée (observateurs, minuteries)

async function route() {
  controller?.abort();
  cleanup?.();
  cleanup = null;
  controller = new AbortController();
  const path = location.pathname;
  let page = null, args = [];
  for (const [re, name] of ROUTES) {
    const m = path.match(re);
    if (m) { page = name; args = m.slice(1); break; }
  }
  const section = page === "tranche" ? "nucleaire" : page;
  document.querySelectorAll("#nav a").forEach((a) => {
    a.toggleAttribute("aria-current", a.pathname.replace(/\/$/, "") === `/next/${section}`);
    if (a.hasAttribute("aria-current")) a.setAttribute("aria-current", "page");
  });
  app.replaceChildren();
  if (!page) {
    app.append(h('<div class="panel" style="margin-top:24px"><div class="body"></div></div>'));
    empty(app.querySelector(".body"), "Page introuvable.", '<a href="/next/">Retour au parc nucléaire</a>');
    return;
  }
  if (!READY.has(page)) {
    app.append(h('<div class="panel" style="margin-top:24px"><div class="body"></div></div>'));
    empty(app.querySelector(".body"), "Page en cours de construction.", 'En attendant, la version Grafana reste sur <a href="/">energy.mgmt0.net</a>.');
    return;
  }
  // Une navigation plus récente pendant le chargement du module annule celle-ci (sinon deux pages s'empilent).
  const signal = controller.signal;
  try {
    const mod = await import(`./pages/${page}.js`);
    if (signal.aborted) return;
    // Pages qui gèrent la plage libre (export FREE_RANGE) : contrôle commun en tête, comme le sélecteur de Grafana.
    if (mod.FREE_RANGE) app.append(freeRangeControl(route));
    const done = await mod.render(app, { args, signal });
    if (typeof done === "function") cleanup = done;
  } catch (e) {
    if (signal.aborted || e.name === "AbortError") return;
    console.error(e);
    app.append(h('<div class="panel" style="margin-top:24px"><div class="body"></div></div>'));
    empty(app.querySelector(".panel:last-child .body"), "Cette page n’a pas pu s’afficher.", "Recharger la page ; si l’erreur persiste, la version Grafana reste sur <a href=\"/\">energy.mgmt0.net</a>.");
  }
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a");
  const href = a?.getAttribute("href");
  if (!href || a.getAttribute("target")) return;
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith("/next/") || url.pathname.startsWith("/next/api/")) return;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  if (url.href === location.href) return;
  history.pushState(null, "", url.href);
  window.scrollTo(0, 0);
  route();
});
window.addEventListener("popstate", route);

// Bouton jour / nuit : thème posé par theme.js avant le rendu ; au changement, la page est redessinée (les cartes
// lisent leurs couleurs au moment du dessin) et le choix est mémorisé.
const themeBtn = document.getElementById("theme");
const showTheme = () => {
  const light = document.documentElement.dataset.theme === "light";
  themeBtn.textContent = light ? "nuit" : "jour";
  themeBtn.setAttribute("aria-label", light ? "Passer en mode nuit" : "Passer en mode jour");
};
themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("theme", next); } catch { /* stockage indisponible : choix pour cette visite */ }
  showTheme();
  route();
});
showTheme();
route();
