// Carte de l'Europe : fond (web/data/europe.json, construit par web/data/build_europe.py), projection et
// position des zones (pays, zones de prix, zones de réglage). Projection orthographique centrée 15°E 52°N :
// les constantes doivent rester celles de build_europe.py.
const L0 = (15 * Math.PI) / 180, P0 = (52 * Math.PI) / 180;
const X0 = -0.43, Y1 = 0.37, K = 1000 / (0.40 - X0);

export function project(lon, lat) {
  const l = (lon * Math.PI) / 180 - L0, p = (lat * Math.PI) / 180;
  const x = Math.cos(p) * Math.sin(l);
  const y = Math.cos(P0) * Math.sin(p) - Math.sin(P0) * Math.cos(p) * Math.cos(l);
  return [(x - X0) * K, (Y1 - y) * K];
}

// Position des nœuds (lon, lat) : centre de gravité électrique approximatif, décalé pour les zones d'un même pays.
const LONLAT = {
  AL: [20.1, 41.1], AT: [14.6, 47.6], BA: [17.8, 44.2], BE: [4.6, 50.6], BG: [25.2, 42.7], CH: [8.2, 46.8],
  CZ: [15.3, 49.8], DE: [10.4, 51.2], DE_LU: [10.4, 51.2], DE_AT_LU: [11.5, 50.0], DK: [9.6, 56.0], DK1: [9.2, 56.2],
  DK2: [12.0, 55.5], EE: [25.5, 58.7], ES: [-3.6, 40.3], FI: [26.0, 62.8], FR: [2.4, 46.6], GB: [-1.8, 52.8],
  GE: [43.4, 42.2], GR: [22.0, 39.4], HR: [16.0, 45.4], HU: [19.4, 47.2], IE: [-8.0, 53.2], IE_SEM: [-7.4, 53.6],
  IT: [12.5, 43.0], "IT-NORTH": [9.9, 45.4], "IT-CNORTH": [11.6, 43.6], "IT-CSOUTH": [13.4, 41.9],
  "IT-SOUTH": [16.0, 40.9], "IT-Calabria": [16.4, 39.0], "IT-Sicily": [14.2, 37.5], "IT-Sardinia": [9.0, 40.1],
  "IT-SACOAC": [9.3, 41.9], LT: [23.9, 55.3], LU: [6.1, 49.8], LV: [24.9, 56.9], MD: [28.5, 47.2], ME: [19.3, 42.8],
  MK: [21.7, 41.6], NIE: [-6.7, 54.6], NL: [5.5, 52.2], NO: [9.5, 61.5], NO1: [10.8, 60.2], NO2: [7.3, 58.8],
  NO2NSL: [6.2, 57.6], NO3: [10.4, 63.3], NO4: [17.0, 68.4], NO5: [6.4, 60.8], PL: [19.2, 52.1], PT: [-8.2, 39.6],
  RO: [24.9, 45.9], RS: [20.8, 44.1], SE: [15.5, 61.0], SE1: [20.5, 66.6], SE2: [16.5, 63.4], SE3: [15.5, 59.3],
  SE4: [13.8, 56.2], SI: [14.8, 46.1], SK: [19.6, 48.7], UA: [31.2, 49.0], XK: [20.9, 42.6],
  DE_50HZ: [12.9, 52.4], DE_AMPRION: [7.5, 50.9], DE_TENNET: [9.8, 52.6], DE_TRANSNET: [9.2, 48.6],
};

export function point(code) {
  const ll = LONLAT[code];
  return ll ? project(ll[0], ll[1]) : null;
}

// Pays du fond à colorer pour une zone (la zone couvre tout le pays) ; null = zone partielle d'un pays
// (Italie, Norvège, Suède, Danemark, Allemagne par gestionnaire), signalée par un disque.
const WHOLE = { DE_LU: ["DE", "LU"], DE_AT_LU: ["DE", "AT", "LU"], IE_SEM: ["IE"] };

export function countriesOf(code) {
  return WHOLE[code] ?? (code.length === 2 ? [code] : null);
}

let base = null;
export async function europe() {
  base ??= fetch("/next/data/europe.json").then((r) => r.json());
  return base;
}
