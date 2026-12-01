// Sources des données, licences et mentions légales.
import { h } from "../lib/ui.js";

const SOURCES = [
  ["https://transparency.entsoe.eu", "ENTSO-E Transparency", "Production par filière et par unité, prix day-ahead, échanges, consommation, capacités, réservoirs", "Réutilisation avec attribution"],
  ["https://data.rte-france.com", "RTE Data", "Production par groupe, indisponibilités REMIT", "Conditions d’utilisation de Data RTE"],
  ["https://odre.opendatasoft.com", "ODRÉ", "Registre national des installations, éCO2mix régional", "Licence Ouverte"],
  ["https://ember-energy.org", "Ember", "Production et émissions mondiales, agrégées ici par pays et par filière", "CC BY 4.0"],
  ["https://cds.climate.copernicus.eu", "Copernicus ERA5", "Facteurs de charge éolien et solaire calculés ici avec atlite. Contient des informations modifiées du service Copernicus Climate Change ; ni la Commission européenne ni l’ECMWF ne sont responsables de leur usage", "Licence Copernicus"],
  ["https://www.openstreetmap.org/copyright", "OpenStreetMap", "Position et puissance des éoliennes, © contributeurs OpenStreetMap", "ODbL"],
  ["https://geo.api.gouv.fr", "geo.api.gouv.fr", "Centres des communes", "Licence Ouverte"],
  ["https://www.naturalearthdata.com", "Natural Earth", "Contours des pays", "Domaine public"],
];

export async function render(app) {
  document.title = "Sources et mentions légales, energy";
  app.append(
    h('<div class="title"><h1>Sources et mentions légales</h1></div>'),
    h(`<section class="panel"><div class="ph"><h2>Données et licences</h2></div><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Source</th><th>Données</th><th>Licence</th></tr></thead>
      <tbody>${SOURCES.map(([url, name, what, lic]) => `<tr><td><a href="${url}">${name}</a></td><td>${what}</td><td>${lic}</td></tr>`).join("")}</tbody></table></div></section>`),
    h(`<section class="panel legal"><div class="ph"><h2>Crédits</h2></div><div class="pb">
      <p>Fork d’<a href="https://energygraph.info">energygraph.info</a>, que son auteur ne maintient plus : choix de modélisation et dashboards d’origine, repris dans la <a href="/grafana/">version Grafana</a>. Code : <a href="https://github.com/huguesdelamure/energy">github.com/huguesdelamure/energy</a>. Police Chivo Mono, <a href="/fonts/OFL.txt">licence OFL</a>.</p>
      <p>Données publiées à titre d’information, sans garantie d’exactitude ni de continuité : les sources corrigent leurs valeurs après coup.</p></div></section>`),
    h(`<section class="panel legal"><div class="ph"><h2>Mentions légales</h2></div><div class="pb">
      <p>Éditeur : Mgmt0, SASU au capital de 100 €, 6 rue d’Armaillé, 75017 Paris, RCS Paris 107 254 567. Directeur de la publication : Hugues Voiturier, président. <a href="https://mgmt0.net/mentions-legales.html">Mentions légales de mgmt0.net</a>.</p>
      <p>Hébergement : auto-hébergé par Mgmt0, sur le réseau MilkyWan (AS2027).</p>
      <p>Contact : <a href="https://github.com/huguesdelamure/energy/issues">issues du dépôt GitHub</a>.</p>
      <p>Ni cookie ni mesure d’audience sur ces pages. Le choix jour ou nuit reste dans le navigateur. Les journaux du serveur web (adresse IP, page, heure) sont gardés 14 jours.</p></div></section>`),
  );
}
