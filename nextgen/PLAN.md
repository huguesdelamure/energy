# energy nextgen

Nouvelle interface d'energy.mgmt0.net, servie sous `/next/` à côté de Grafana, qui ne change pas.
Même couverture fonctionnelle que les 24 dashboards, langage visuel validé le 27/11/2026 (maquette v2 :
sombre, dense, panneaux, codes de tranches).

## Pile

| Couche | Choix | Raison |
|---|---|---|
| Données | PostgreSQL + TimescaleDB existants, collecteurs inchangés | modèle bon, déjà alimenté |
| Agrégats | tables `agg.*` remplies par un script et un timer | TimescaleDB édition Apache : pas d'agrégats continus |
| API | Python stdlib (`http.server`) + `psycopg` déjà installé, rôle PG `energy_api` | aucune dépendance nouvelle |
| Front | HTML + modules JS natifs, sans étape de build ; graphiques SVG et Canvas maison (`web/lib/`) | rien à compiler ni Node sur Lauren, code lisible |
| Cartes raster | deck.gl déjà vendoré (`vendor/`), au dernier lot seulement | 475 000 éoliennes et rasters ERA5 |

Écart avec la proposition initiale : ni Svelte, ni uPlot, ni D3, ni MapLibre. L'API réduit les données
côté serveur (2 000 points au plus par série), donc le SVG suffit, et le site se modifie sans chaîne de build.

## API

`GET /next/api/<endpoint>?<params>`, réponse JSON `{"meta": {...}, "data": ...}` ; dates ISO 8601,
puissances en MW, énergies en TWh. Cache mémoire de 5 min par URL. Erreurs : `{"error": "..."}` + code HTTP.
Le rôle `energy_api` n'a que `EXECUTE` sur les fonctions `api.*`, un `statement_timeout` de 15 s et des
transactions en lecture seule.

Les fonctions `api.*` reprennent celles de Grafana (`rte.*`, `entsoe.*`, ...) quand leur forme convient, et les
adaptent sinon. Elles renvoient des colonnes nommées, sans `__text`/`__value` ni trame large, et lisent les
agrégats dès que la plage dépasse 90 jours.

Une seule définition de « dernière version REMIT » (`raw.rte_segments` : dernière publication par
`identifier`, DISMISSED exclu), partagée par la matrice, les compteurs et la table des retours. Le type
(programmé ou fortuit) est porté par chaque segment.

## Pages et couverture

| Page `/next/...` | Dashboards d'origine | Endpoints | Sources SQL | Agrégat |
|---|---|---|---|---|
| `nucleaire` | Overview, Availability timeline, Aggregated availability, Yearly aggregated availability | `nuclear/status`, `nuclear/matrix`, `nuclear/availability`, `nuclear/production`, `nuclear/returns`, `nuclear/vintages` | `raw.rte_segments`, `rte.availability_sum_raw_*`, `rte.generation_aggregated_of_production_type` | `agg.rte_unit_daily` |
| `nucleaire/<tranche>` | Unit availability | `nuclear/unit`, `nuclear/unit/outages` | `rte.availability_per_unit_raw`, `rte.generation_per_unit`, `rte.unavailabilities_per_unit` | `agg.rte_unit_daily` |
| `unites` | Units generation variations, Production per unit (ENTSO-E), Units charge factor duration curve | `units/rte`, `units/rte/delta`, `units/entsoe`, `units/duration` | `rte.generation_per_units_*`, `entsoe.generation_per_units`, `entsoe.cum_histo_per_unit` | `agg.rte_unit_daily` |
| `europe` | Production per countries and types, Heatmap, Cumulative yearly production, Coverage of demand, Correlatograms | `europe/generation`, `europe/heatmap`, `europe/cumulative`, `europe/coverage`, `europe/correlation` | `entsoe.generation_*`, `entsoe.cum_histo_per_countries_prod_types`, `entsoe.correlatogram`, `entsoe.capacities_*` | `agg.entsoe_gen_daily` |
| `prix` | Euro Day Ahead Prices, Cumulative negative hours, Capture price and rate | `prices/day-ahead`, `prices/distribution`, `prices/negative`, `prices/capture` | `entsoe.day_ahead_prices`, `entsoe.cumulative_negative_day_ahead_prices`, `entsoe.capture_price` | `agg.price_daily` |
| `echanges` | Interconnect physical flow and commercial exchange | `flows/graph`, `flows/net` | `entsoe.flow_graph_edges_eic`, `entsoe.flow_net_interpolated`, `raw.border` | non |
| `monde` | Production x CO2 mosaic, Change in production, exchange and demand | `world/mosaic`, `world/factors`, `world/waterfall` | `ember.*` | non (annuel et mensuel) |
| `eolien-solaire` | Onshore wind CF per installation year, Production capacities | `odre/cf-vintage`, `odre/violin`, `odre/coverage`, `map/capacities` | `odre.*`, `map.generation_capacities` | non |
| `cartes` | Wind and solar CF map, Wind turbines CF map | fichiers statiques existants (`/static/`) + `units/entsoe` | ERA5, OSM | non |

L'accueil (`/next/`) est la page `nucleaire`. Chaque page garde ses réglages dans l'URL : période, pays,
filières, tranche.

## Lots

0. Socle et nucléaire : agrégat `agg.rte_unit_daily`, rôle, API, tokens, `web/lib/`, pages `nucleaire` et `nucleaire/<tranche>`.
1. Prix et Europe : premier graphique empilé par filière, couleurs de filières déclarées une fois en tokens.
2. Échanges (carte SVG des frontières depuis `raw.border`) et Unités.
3. Monde (Ember).
4. Éolien et solaire (ODRÉ, capacités).
5. Cartes deck.gl (ERA5, éoliennes OSM).

Chaque lot est vérifié en local contre la base de Lauren par tunnel SSH, avant toute mise en production.

## Mise en production (accord de Hugues requis, en une fois)

- rôle `energy_api`, schémas `agg` et `api` (SQL idempotent `nextgen/sql/`) ;
- remplissage initial des agrégats en arrière-plan, puis timer de rafraîchissement ;
- service `energy-nextgen.service` (utilisateur `energy`, écoute `127.0.0.1:8090`) ;
- Apache : `/next/` servi depuis `/opt/energy/nextgen/web`, `/next/api/` mandaté vers 8090, déclarés avant le
  mandataire Grafana, comme `/static/`.

Retour arrière : `a2disconf`/retrait des deux directives Apache, `systemctl disable --now energy-nextgen`,
`DROP SCHEMA api, agg CASCADE`, `DROP ROLE energy_api`. Grafana n'est touché à aucune étape.

## Corrections relevées sur la maquette

- « Fortuits » : arrêts fortuits à puissance nulle seulement (CRUAS 4, fortuit mais à 328 MW, est une réduction).
- Production et disponibilité servies au même horodatage (dernière heure de production publiée).
- Puissance installée : `raw.rte_unit.installed_capacity` des tranches où `in_service_until` est NULL
  (57 tranches, 62 970 MW au 27/11/2026) ; Fessenheim exclue par cette borne, pas par son nom.
