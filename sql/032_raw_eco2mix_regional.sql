-- éCO2mix régional temps réel (RTE, open data ODRÉ, jeu eco2mix-regional-tr) : pas de 15 minutes, MW, par région
-- administrative (code INSEE). Le jeu source ne garde que le mois en cours et les deux précédents (le 28/11/2026 : depuis
-- le 01/09/2026 00:00 de Paris) : l'historique se constitue ici, passage après passage (collector/eco2mix_collect.py).
-- Pas de détail hydraulique (fil, lac, STEP) ni éolien (terrestre, en mer) au niveau régional ; les taux TCO/TCH
-- du jeu se recalculent depuis ces colonnes et ne sont pas gardés.
-- Idempotent. À exécuter en postgres.
SET ROLE energy;

CREATE TABLE IF NOT EXISTS raw.eco2mix_region (
  region_code   text NOT NULL,         -- code INSEE de la région (84 = Auvergne-Rhône-Alpes)
  "time"        timestamptz NOT NULL,  -- début du pas de 15 minutes
  region        text,
  consommation  real,
  thermique     real,
  nucleaire     real,
  eolien        real,
  solaire       real,
  hydraulique   real,
  pompage       real,                  -- consommation des STEP, négative
  bioenergies   real,
  ech_physiques real,                  -- solde des échanges avec les régions voisines, négatif si exportatrice
  stockage_batterie   real,
  destockage_batterie real,
  updated       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (region_code, "time")
);
SELECT create_hypertable('raw.eco2mix_region', by_range('time', INTERVAL '3 months'), if_not_exists => true);

RESET ROLE;
