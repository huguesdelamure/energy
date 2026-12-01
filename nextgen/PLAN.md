# energy nextgen

Nouvelle interface d'energy.mgmt0.net, servie à la racine ; Grafana est sous `/grafana/` depuis le 01/12/2026 (avant : `/next/` et la racine, redirigés).
Même couverture fonctionnelle que les 24 dashboards, langage visuel validé le 27/11/2026 (maquette v2 :
sombre, dense, panneaux, codes de tranches).

## Pile

| Couche | Choix | Raison |
|---|---|---|
| Données | PostgreSQL + TimescaleDB existants, collecteurs inchangés | modèle bon, déjà alimenté |
| Agrégats | tables `agg.*` remplies par un script et un timer | TimescaleDB édition Apache : pas d'agrégats continus |
| API | Python stdlib (`http.server`) + `psycopg` déjà installé, rôle PG `energy_api` | aucune dépendance nouvelle |
| Front | HTML + modules JS natifs, sans étape de build ; graphiques SVG et Canvas maison (`web/lib/`) | rien à compiler ni Node sur Lauren, code lisible |
| Cartes raster | canvas maison (`web/lib/map*.js`), rasters ERA5 lus par `<video>`, lecteur Arrow maison | deck.gl n’existe ici que dans le bundle React du plugin Grafana |

Écart avec la proposition initiale : ni Svelte, ni uPlot, ni D3, ni MapLibre. L'API réduit les données
côté serveur (2 000 points au plus par série), donc le SVG suffit, et le site se modifie sans chaîne de build.

## API

`GET /api/<endpoint>?<params>`, réponse JSON `{"meta": {...}, "data": ...}` ; dates ISO 8601,
puissances en MW, énergies en TWh. Cache mémoire de 5 min par URL. Erreurs : `{"error": "..."}` + code HTTP.
Le rôle `energy_api` n'a que `EXECUTE` sur les fonctions `api.*`, un `statement_timeout` de 15 s et des
transactions en lecture seule.

Les fonctions `api.*` reprennent celles de Grafana (`rte.*`, `entsoe.*`, ...) quand leur forme convient, et les
adaptent sinon. Elles renvoient des colonnes nommées, sans `__text`/`__value` ni trame large, et lisent les
agrégats dès que la plage dépasse 90 jours.

Une seule définition de « dernière version REMIT » (`raw.rte_segments` : dernière publication par
`identifier`, DISMISSED exclu), partagée par la matrice, les compteurs et la table des retours. Le type
(programmé ou fortuit) est porté par chaque segment.

## Pages et couverture (état au 27/11/2026)

Les endpoints appellent les fonctions des dashboards Grafana telles quelles quand elles conviennent (droit
`EXECUTE` de `energy_api` sur `entsoe`, `rte`, `ember`, `odre`, `map`, toutes `SECURITY DEFINER`) : même calcul,
donc mêmes chiffres. Les fonctions `api.*` et les agrégats `agg.*` ne servent qu'aux longues périodes et aux
corrections de défauts des fonctions d'origine.

| Page `/...` | Dashboards d'origine (uid) | Endpoints | Agrégats |
|---|---|---|---|
| `nucleaire` | Overview (q7Ip), Availability timeline (cM9g), Aggregated availability (uMjg), Yearly (vJYZ) | `nuclear/status` (`as_of`), `recent`, `availability`, `production`, `yearly`, `outages` | `rte_unit_daily`, `nuclear_avail_daily` |
| `nucleaire/<tranche>` | Unit availability (gr_6) | `nuclear/unit` (`as_of`) | `rte_unit_daily` |
| `unites` | Units generation variations (14D8), Production per unit (VHZH), Charge factor duration curve (FpgR) | `units/rte/types`, `units/rte`, `units/rte/delta`, `units/entsoe/list`, `units/entsoe`, `units/entsoe/duration` | non |
| `europe` (`?vue=`) | Production per countries and types (iLGJ), Heatmap (e280), Cumulative yearly (J4Uf), Coverage of demand (THFJ), Correlatograms (a7e9), + mix par filière | `europe/mix`, `compare`, `heatmap`, `cumulative`, `coverage`, `correlation`, `countries`, `zones` | `entsoe_gen_daily` |
| `prix` | Euro Day Ahead Prices (KIDs : série, carte, histogramme, heatmap), Cumulative negative hours (c9e5), Capture price and rate (a9b7) | `prices/zones`, `day-ahead`, `wide`, `overview`, `negative`, `capture` | `price_daily` |
| `echanges` | Interconnect physical flow and commercial exchange (7dWs) | `flows/graph`, `flows/net` | `flow_daily` (pas ≥ 1 jour) |
| `monde` | Production x CO2 mosaic (Q9d2), Change in production, exchange and demand (d6be) | `world/dates`, `mosaic`, `factors`, `areas`, `from`, `durations`, `waterfall` | non |
| `eolien-solaire` | Onshore wind CF per installation year (KhwOJ) | `odre/cf-vintage`, `violin`, `coverage` | non |
| `cartes` (`?carte=`) | Production capacities (WC9L), Wind and solar CF map (f487), Wind turbines CF map (b550) | `maps/capacities`, `capacity-names`, `cf-days`, `generation`, `units`, `unit-generation` (`step`) + `/static/` | non |

Home (e72) : la barre de navigation la remplace.

Différences avec Grafana :
- `rte.generation_per_units_*` ignorent leur filtre de type (paramètre masqué par la colonne) : la page Unités lit
  `api.rte_units*` (`260_api_units.sql`) ; `entsoe.cum_histo_per_unit` normalise par un maximum aberrant
  (32 767 MW) : capacité de référence = quantile 99,9 % sur 3 ans. Échanges en solde net : les fonctions SQL
  partent du seul sens from_id < to_id et perdent les frontières publiées dans l'autre sens seulement (SE vers DK en
  day-ahead commercial depuis 2025) ; le solde est calculé dans `flows.py` depuis les arêtes orientées, identique
  sur toutes les autres arêtes (vérifié). Corrections, pas des pertes de fonction.
- Production ENTSO-E (corrigé le 27/11/2026 dans Grafana et nextgen, `raw.gen_hourly`,
  `entsoe.generation_per_countries`, `api.country_mix`, `agg.refresh_entsoe_gen_daily`) : jusqu'au 19/12/2024,
  ENTSO-E ne publie qu'un sens par pas pour les STEP, l'autre reste NULL ; la moyenne ignorait ces pas et
  surestimait turbinage et pompage (agrégat France 2019 : 8,7 TWh au lieu de 5,0, jamais mesuré dans Grafana). Sens non publié compté 0 (consommation
  complétée pour le stockage seulement). Grafana et nextgen restent identiques.
- Limites de période : Unités RTE 92 jours (4,5 Mo de séries horaires pour le nucléaire), Cartes 400 jours,
  20 ans ailleurs ; au-delà, message explicite. Corrélations sur 5 ans : environ 20 s à froid (même fonction que
  Grafana), puis cache.
- Sélecteur de temps : « Période libre » du … au … (`?du=&au=`) en tête de Nucléaire (matrice, prévisions
  successives, messages REMIT), Europe, Prix, Échanges, Unités, Cartes (courbes de production, un an au plus,
  moyennées à l'heure au-delà de 31 jours et au jour au-delà de 92) et des fiches tranche, prioritaire sur les
  périodes des panneaux, comme le sélecteur global de Grafana.
- Nombre de séries : chaque série garde un style unique (6 couleurs validées x 6 motifs de trait) au lieu de
  couleurs recyclées : comparaison jusqu'à 36 pays x filières (6 filières pour 6 pays … 1 pour 36), prix capturé
  6 zones x tous profils, cartes 12 pays x 3 filières ou 12 unités.
- Présentation : heatmap Europe en MW moyens au lieu de kWh ; histogrammes tracés à l'endroit (Grafana les tourne
  de 90°) ; cartes en canvas maison (pas de deck.gl) sur contours Natural Earth, sans fond tuilé : un fond tuilé
  ferait appeler un serveur de tuiles tiers par chaque visiteur (décision de Hugues).
- Identique par construction : courbes RTE saisies à la main (`rte-*`), fonction vide en base, vides dans les deux ;
  couches MVT des éoliennes, désactivées dans le dashboard Grafana.
- Éolien terrestre par année d'installation : années de production lues en base (`odre.production_years`, Grafana et
  nextgen), l'original s'arrêtait à 2023 ; références IRENA (2021) et RTE (2022) inchangées.
- Types d'arrêt nucléaire (ASR, VP, VD, VC) : déduits de la durée annoncée (`350_api_nuclear_outages.sql`), REMIT ne
  les publie pas ; affichés en toutes lettres. Motifs tirés des remarques REMIT.
- `entsoe.cum_histo_per_unit` : capacité calculée une fois par unité, hors valeurs à 32 767 MW (Grafana dépassait 10 s).
- Éolien en mer (`eolien-en-mer`, `340_api_offshore.sql`) : signe remis à l'endroit du 01/08 au 19/09/2023, publié inversé
  par RTE (Saint-Nazaire, Saint-Brieuc) ; ni Grafana ni Unités ne le corrigent.
- Facteurs d'émission Ember : la fonction ne renvoie aucun facteur chiffré (comme Grafana), affiché tel quel.

Tests : `py_compile` et `node --check` sur tout ; `sloplint` sur `app.css` (0 échec) ; appel de chaque route avec ses paramètres par défaut puis
absurdes (200 ou 400, jamais 500) ; captures de bout en bout dans Firefox Developer Edition (WebDriver BiDi)
sur l'API locale, à 1 280 et 390 px, sans erreur console ni débordement horizontal ; sonde qui clique chaque choix
de chaque page et survole chaque graphique (aucune erreur) ; Cartes testée avec un échantillon de `/static/`
servi par `server.py --static`. 

## Parité avec Grafana : liste de contrôle (validée par Hugues le 28/11/2026, contrôles reformulés le 01/12/2026)

Chaque dashboard Grafana est repris par une page, en appelant la même fonction SQL quand c'est possible (mêmes
chiffres par construction) ; pas de comparaison visuelle page par page ; les écarts voulus sont listés dans « Différences avec Grafana » ci-dessus.

| Dashboard Grafana | Page nextgen | Contrôle fait |
|---|---|---|
| Overview, Availability timeline, Aggregated availability, Yearly | `nucleaire` | production FR ENTSO-E contre RTE : 0,4 % d'écart ; cumul nucléaire FR 2024 et 2025 : 360,09 et 371,50 TWh, mêmes valeurs par la fonction Grafana et par l'API (relu le 01/12/2026) |
| Unit availability | `nucleaire/<tranche>` | mêmes paliers REMIT ; période « depuis 2015 » |
| Units generation variations, Production per unit, Charge factor duration curve | `unites` | fonctions `rte.*` d'origine ; défaut du filtre de type corrigé (`api.rte_units*`) |
| Production per countries and types, Heatmap, Cumulative yearly, Coverage of demand, Correlatograms | `europe` | mêmes fonctions `entsoe.*` ; STEP France 2019 : 5,02 TWh turbinés par la fonction Grafana et par l'API (relu le 01/12/2026) ; 5,45 TWh pompés : agrégat et API seulement, Grafana n'affiche pas le pompage |
| Euro Day Ahead Prices, Cumulative negative hours, Capture price and rate | `prix` | heures négatives FR 2023 et 2024 : 147 et 352, mêmes valeurs par la fonction Grafana et par l'API (relu le 01/12/2026) |
| Interconnect physical flow and commercial exchange | `echanges` | solde FR par arêtes et par solde : −300 contre −299,5 MW ; solde net identique sur toutes les arêtes, plus SE vers DK conservée |
| Production x CO2 mosaic, Change in production, exchange and demand | `monde` | fonctions `ember.*` d'origine |
| Onshore wind CF per installation year | `eolien-solaire` | ODRÉ 2022 : facteur de charge 22 %, 91 % de la production RTE |
| Production capacities, Wind and solar CF map, Wind turbines CF map | `cartes` | mêmes fonctions `map.*` et fichiers `/static/` |
| Home | barre de navigation | |

Pages sans équivalent Grafana (ajouts, pas de parité à établir) : `hydraulique`, `thermique`, `eolien-en-mer`, `sources`, panneau régional
éCO2mix. Vérifiées par trois audits de code, la sonde de clics et des recoupements de sources (REMIT, ODRÉ, RTE).

Tests à chaque lot : routes de l'API (paramètres par défaut puis absurdes : 200 ou 400, jamais 500), sonde qui
clique chaque choix et survole chaque graphique sur toutes les pages en production, captures à 1 280 et 390 px,
modes jour et nuit, `sloplint` sans échec.

## Lots

0. Socle et nucléaire : agrégat `agg.rte_unit_daily`, rôle, API, tokens, `web/lib/`, pages `nucleaire` et `nucleaire/<tranche>`.
1. Prix et Europe : premier graphique empilé par filière, couleurs de filières déclarées une fois en tokens.
2. Échanges (carte SVG des frontières depuis `raw.border`) et Unités.
3. Monde (Ember).
4. Éolien et solaire (ODRÉ, capacités).
5. Cartes deck.gl (ERA5, éoliennes OSM).

Chaque lot est vérifié en local contre la base de Lauren par tunnel SSH, avant toute mise en production.

## Mise en production (faite le 28/11/2026, accord de Hugues)

En place sur Lauren : API `/opt/energy/nextgen/api` (service `energy-nextgen`, 127.0.0.1:8090,
`/etc/energy/nextgen.env`, pgpass `/etc/energy/api.pgpass` en energy:energy 600), front `/srv/energy/web`
(root, lecture seule), `deploy/apache/energy.conf` (`/api/`, `/grafana/`, redirections), timer `energy-agg-refresh` actif. Mise à jour : archives de `nextgen/api` et `nextgen/web`
extraites aux mêmes chemins, puis `systemctl restart energy-nextgen` (le front n'a pas d'étape de build).
Collecte : un service par jeu ENTSO-E, `entsoe-update@<jeu>` (A75, A73, A44, A65, A69, A11, A09, A09DA ; timers
horaires étalés de :20 à :30, 1,5 s entre deux requêtes par processus) : un jeu lent ou en erreur ne retarde pas les
autres ; `entsoe-update.service` reste pour un passage complet à la main ; `entsoe-reservoir.timer` (A72, quotidien), `eco2mix-regional.timer` (horaire).

Procédure suivie :

- rôle `energy_api`, schémas `agg` et `api` (SQL idempotent `nextgen/sql/`) ;
- remplissage initial des agrégats en arrière-plan, puis timer de rafraîchissement ;
  le timer appelle, en postgres : `agg.refresh_rte_unit_daily(J-3)`, `agg.refresh_nuclear_avail_daily(J-400)`,
  `agg.refresh_entsoe_gen_daily(J-7)` (ENTSO-E republie les jours récents), `agg.refresh_price_daily(J-3)`
  (le day-ahead publie J+1), `agg.refresh_flow_daily(J-7)` ; remplissages initiaux faits sur Lauren le 27/11/2026 ;
  unités prêtes dans `nextgen/deploy/` (`energy-agg-refresh.service/.timer`, `energy-nextgen.service`,
  puis retiré : tout est dans `deploy/apache/energy.conf`) ; fichier `/etc/energy/nextgen.env` (PGHOST, PGDATABASE, PGUSER=energy_api, PGPASSFILE) ;
- service `energy-nextgen.service` (utilisateur `energy`, écoute `127.0.0.1:8090`) ;
- Apache : racine servie depuis `/srv/energy/web`, `/api/` mandaté vers 8090, `/grafana/` vers 3000 (préfixe retiré).

Retour arrière : remettre `energy.conf`, `grafana.conf` et le drop-in Grafana de `/root/energy-avant-racine.Mgvt`, `systemctl disable --now energy-nextgen`,
`DROP SCHEMA api, agg CASCADE`, `REVOKE ... ON SCHEMA entsoe, rte, ember, odre, map FROM energy_api`, `DROP ROLE energy_api`.

## Corrections relevées sur la maquette

- « Fortuits » : arrêts fortuits à puissance nulle seulement (CRUAS 4, fortuit mais à 328 MW, est une réduction).
- Production et disponibilité servies au même horodatage (dernière heure de production publiée).
- Puissance installée : `raw.rte_unit.installed_capacity` des tranches où `in_service_until` est NULL
  (57 tranches, 62 970 MW au 27/11/2026) ; Fessenheim exclue par cette borne, pas par son nom.
