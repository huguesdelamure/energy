-- A72 : remplissage agrégé des réservoirs et des STEP (ENTSO-E 16.1.D), hebdomadaire, par pays. Idempotent.
SET ROLE energy;

-- time = lundi de la semaine, ramené à 00:00 UTC par le collecteur (l'API date la semaine au lundi 00:00 heure
-- locale, dont l'expression UTC dépend de la fenêtre demandée). dur en minutes (10080).
CREATE TABLE IF NOT EXISTS raw.reservoir (
  time      timestamptz NOT NULL,
  domain_id smallint NOT NULL REFERENCES raw.domain,
  dur       int NOT NULL,
  mwh       real NOT NULL,
  PRIMARY KEY (domain_id, time)
);

RESET ROLE;
