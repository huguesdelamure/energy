// Rasters de facteur de charge ERA5 : une vidéo H.264 par jour et par filière (static/cf/AAAA/MM/JJ/{w,s}_crf22.mp4),
// 1 440 x 720 pixels sur le globe (0,25°, ouest -180, nord 90), 24 images = heures UTC 0 à 23, gris = facteur de
// charge (0 à 255). Même source et même lecture que le plugin Grafana (canal R après décodage).

export const STATIC = window.__ENERGY_STATIC || "/static/";
export const RASTER = { width: 1440, height: 720, west: -180, north: 90, step: 0.25 };

const videos = new Map(); // url -> Promise<HTMLVideoElement>
const frames = new Map(); // url#heure -> Uint8Array (LRU simple)
const FRAMES_MAX = 96;

export const rasterUrl = (day, kind) => `${STATIC}cf/${day.slice(0, 4)}/${day.slice(5, 7)}/${day.slice(8, 10)}/${kind}_crf22.mp4`;

function once(el, ok, ko = "error") {
  return new Promise((resolve, reject) => {
    const done = () => { el.removeEventListener(ok, done); el.removeEventListener(ko, fail); resolve(); };
    const fail = () => { el.removeEventListener(ok, done); el.removeEventListener(ko, fail); reject(new Error(`vidéo illisible : ${el.src}`)); };
    el.addEventListener(ok, done);
    el.addEventListener(ko, fail);
  });
}

function video(url) {
  if (!videos.has(url)) {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.crossOrigin = "anonymous";
    v.playsInline = true;
    const p = once(v, "loadeddata").then(() => v);
    v.src = url;
    p.catch(() => videos.delete(url));
    videos.set(url, p);
    if (videos.size > 8) videos.delete(videos.keys().next().value);
  }
  return videos.get(url);
}

let queue = Promise.resolve();

/** Valeurs (0..255) d'une heure UTC d'un raster : Uint8Array de 1 440 x 720. Les lectures sont sérialisées. */
export function rasterFrame(day, kind, hour) {
  const url = rasterUrl(day, kind);
  const key = `${url}#${hour}`;
  if (frames.has(key)) {
    const f = frames.get(key);
    frames.delete(key);
    frames.set(key, f);
    return f;
  }
  const job = queue.then(async () => {
    const v = await video(url);
    v.currentTime = (hour + 0.5) / 24; // 24 images par seconde : l'image de l'heure h couvre [h/24, (h+1)/24[
    await once(v, "seeked");
    const c = document.createElement("canvas");
    c.width = RASTER.width;
    c.height = RASTER.height;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, RASTER.width, RASTER.height);
    const rgba = ctx.getImageData(0, 0, RASTER.width, RASTER.height).data;
    // Les vidéos portent la valeur sur toute la plage 0..255 mais sans drapeau de plage : le navigateur les décode en
    // plage limitée et étire R = (Y - 16) x 255 / 219. On revient à Y ; 0 et 255 restent des bornes écrêtées
    // (facteur de charge < 6 % ou > 92 %). Le plugin Grafana lisait Y directement (WebCodecs).
    const inv = new Uint8Array(256);
    for (let r = 0; r < 256; r++) inv[r] = r === 0 ? 0 : r === 255 ? 255 : Math.round((r * 219) / 255 + 16);
    const out = new Uint8Array(RASTER.width * RASTER.height);
    for (let i = 0; i < out.length; i++) out[i] = inv[rgba[4 * i]];
    return out;
  });
  queue = job.catch(() => {});
  frames.set(key, job);
  job.catch(() => frames.delete(key));
  if (frames.size > FRAMES_MAX) frames.delete(frames.keys().next().value);
  return job;
}

/** Valeur du raster (0..1) au point lon, lat ; 0 et 1 signifient « < 6 % » et « > 92 % » (écrêtage du décodage). */
export function sample(values, lon, lat) {
  const i = Math.floor((lon - RASTER.west) / RASTER.step);
  const j = Math.floor((RASTER.north - lat) / RASTER.step);
  if (i < 0 || j < 0 || i >= RASTER.width || j >= RASTER.height) return null;
  return values[j * RASTER.width + i] / 255;
}

/** Image colorisée du raster (canvas 1 440 x 720) avec une rampe de 256 couleurs RGBA. */
export function colorize(values, lut) {
  const c = document.createElement("canvas");
  c.width = RASTER.width;
  c.height = RASTER.height;
  const ctx = c.getContext("2d");
  const img = ctx.createImageData(RASTER.width, RASTER.height);
  const d = img.data;
  for (let i = 0; i < values.length; i++) {
    const k = 4 * values[i];
    d[4 * i] = lut[k]; d[4 * i + 1] = lut[k + 1]; d[4 * i + 2] = lut[k + 2]; d[4 * i + 3] = lut[k + 3];
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Couche raster : l'image globale est posée sur la projection (linéaire, donc un seul drawImage). */
export function rasterLayer(get) {
  return (ctx, v) => {
    const img = get();
    if (!img) return;
    const x0 = v.x(RASTER.west), x1 = v.x(RASTER.west + RASTER.width * RASTER.step);
    const y0 = v.y(RASTER.north), y1 = v.y(RASTER.north - RASTER.height * RASTER.step);
    ctx.imageSmoothingEnabled = v.span < 40; // pixels nets à grande échelle, lissés en zoom
    ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0);
  };
}

/** Facteur de charge lisible, bornes écrêtées comprises. */
export function cfText(cf) {
  if (cf == null) return "–";
  if (cf <= 0) return "< 6 %";
  if (cf >= 1) return "> 92 %";
  return `${Math.round(cf * 100)} %`;
}
