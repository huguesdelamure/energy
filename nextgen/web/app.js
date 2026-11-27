// Routage côté client sous /next/ : chaque page est un module chargé à la demande.
import { empty, h } from "./lib/ui.js";

const ROUTES = [
  [/^\/next\/?$/, "nucleaire"],
  [/^\/next\/nucleaire\/?$/, "nucleaire"],
  [/^\/next\/nucleaire\/([A-Z]{3}\d)\/?$/i, "tranche"],
  [/^\/next\/unites\/?$/, "unites"],
  [/^\/next\/europe\/?$/, "europe"],
  [/^\/next\/prix\/?$/, "prix"],
  [/^\/next\/echanges\/?$/, "echanges"],
  [/^\/next\/eolien-solaire\/?$/, "eolien-solaire"],
  [/^\/next\/monde\/?$/, "monde"],
];
const READY = new Set(["nucleaire", "tranche"]);

const app = document.getElementById("app");
let controller = null;

async function route() {
  controller?.abort();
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
  const mod = await import(`./pages/${page}.js`);
  await mod.render(app, { args, signal: controller.signal });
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
route();
