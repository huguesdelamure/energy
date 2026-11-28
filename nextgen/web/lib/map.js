// Carte canvas maison : projection équirectangulaire (linéaire en longitude et latitude, donc alignée sur les rasters
// ERA5 à 0,25°), déplacement à la souris, zoom à la molette ou aux boutons, couches dessinées par l'appelant.
// Rien à télécharger hors les données : pas de fond de carte tuilé, les contours de pays viennent de Natural Earth.

const DPR = () => Math.min(2, window.devicePixelRatio || 1);

/** Couleur CSS calculée d'un token (--color-…), pour le canvas. */
export function token(el, name) {
  return getComputedStyle(el).getPropertyValue(name).trim() || getComputedStyle(el).getPropertyValue("--color-muted").trim();
}

/**
 * opts : { bbox: [ouest, sud, est, nord] | center: [lon, lat] et span (degrés de longitude visibles), height, minSpan, maxSpan,
 *          layers: [(ctx, view) => void], hover: (view, x, y) => html | null, readout, idle, ariaLabel }
 * view : { w, h, x(lon), y(lat), lon(x), lat(y), span, scale (px par degré de longitude) }
 * Renvoie { redraw, reset, destroy, view() }.
 */
export function mapView(container, opts) {
  const { height = 480, minSpan = 0.5, maxSpan = 360, readout } = opts;
  // Vue initiale : emprise [ouest, sud, est, nord] ajustée à la largeur réelle, ou centre et largeur en degrés.
  const box = opts.bbox;
  const home = box ? { lon: (box[0] + box[2]) / 2, lat: (box[1] + box[3]) / 2, span: 0 } : { lon: opts.center[0], lat: opts.center[1], span: opts.span };
  const cosRef = Math.cos((home.lat * Math.PI) / 180); // fixé : la projection reste linéaire quand on déplace la vue
  const fit = (width) => { if (box) home.span = Math.max(box[2] - box[0], ((box[3] - box[1]) * width) / (height * cosRef)); };
  let state = { ...home };
  let w = 0, frame = 0;

  const wrap = document.createElement("div");
  wrap.className = "cmap";
  wrap.style.height = `${height}px`;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", opts.ariaLabel || "Carte");
  canvas.tabIndex = 0;
  const ctrl = document.createElement("div");
  ctrl.className = "mzoom";
  ctrl.innerHTML = '<button type="button" data-z="in" aria-label="Zoomer">+</button><button type="button" data-z="out" aria-label="Dézoomer">−</button><button type="button" data-z="home" aria-label="Revenir à la vue initiale">⌂</button>';
  wrap.append(canvas, ctrl);
  container.replaceChildren(wrap);

  const makeView = () => {
    const scale = w / (state.span * cosRef); // px par degré de latitude ; la longitude est comprimée par cosRef
    const kx = scale * cosRef, ky = scale;
    return {
      w, h: height, span: state.span, scale: kx,
      x: (lon) => w / 2 + (lon - state.lon) * kx,
      y: (lat) => height / 2 - (lat - state.lat) * ky,
      lon: (x) => state.lon + (x - w / 2) / kx,
      lat: (y) => state.lat - (y - height / 2) / ky,
    };
  };

  const draw = () => {
    frame = 0;
    if (!w) return;
    const dpr = DPR();
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${height}px`;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, height);
    const view = makeView();
    for (const layer of opts.layers) layer(ctx, view);
  };
  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };

  const ro = new ResizeObserver(() => {
    const nw = Math.round(wrap.clientWidth);
    if (nw && nw !== w) {
      const first = !w;
      w = nw;
      if (first && box) { fit(w); state = { ...home }; }
      draw();
    }
  });
  ro.observe(wrap);

  const zoom = (factor, px = w / 2, py = height / 2) => {
    const v = makeView();
    const lon = v.lon(px), lat = v.lat(py);
    const span = Math.min(maxSpan, Math.max(minSpan, state.span * factor));
    const k = span / state.span;
    state = { span, lon: lon - (lon - state.lon) * k, lat: lat - (lat - state.lat) * k };
    redraw();
  };
  ctrl.addEventListener("click", (e) => {
    const z = e.target.closest("button")?.dataset.z;
    if (z === "in") zoom(1 / 1.6);
    else if (z === "out") zoom(1.6);
    else if (z === "home") { state = { ...home }; redraw(); }
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoom(Math.exp(e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => {
    const r = canvas.getBoundingClientRect();
    zoom(1 / 1.6, e.clientX - r.left, e.clientY - r.top);
  });
  canvas.addEventListener("keydown", (e) => {
    const step = state.span / 8, v = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step * cosRef], ArrowDown: [0, -step * cosRef] }[e.key];
    if (v) { e.preventDefault(); state = { ...state, lon: state.lon + v[0], lat: state.lat + v[1] }; redraw(); }
    else if (e.key === "+" || e.key === "=") zoom(1 / 1.6);
    else if (e.key === "-") zoom(1.6);
  });

  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, lon: state.lon, lat: state.lat };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointerup", () => { drag = null; });
  canvas.addEventListener("pointermove", (e) => {
    const v = makeView();
    if (drag) {
      const kx = v.scale, ky = v.scale / cosRef;
      state = { ...state, lon: drag.lon - (e.clientX - drag.x) / kx, lat: drag.lat + (e.clientY - drag.y) / ky };
      redraw();
      return;
    }
    if (!opts.hover || !readout) return;
    const r = canvas.getBoundingClientRect();
    const html = opts.hover(v, e.clientX - r.left, e.clientY - r.top);
    readout.innerHTML = html ?? (opts.idle || "&nbsp;");
  });
  canvas.addEventListener("pointerleave", () => { if (readout) readout.innerHTML = opts.idle || "&nbsp;"; });
  if (readout) readout.innerHTML = opts.idle || "&nbsp;";

  return {
    redraw,
    view: makeView,
    destroy: () => { ro.disconnect(); if (frame) cancelAnimationFrame(frame); },
  };
}

/** Contours de pays (GeoJSON Natural Earth) préparés pour le dessin : anneaux en Float32Array et emprises. */
export function prepareCountries(geojson) {
  const out = [];
  for (const ft of geojson.features) {
    const g = ft.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const poly of polys) {
      for (const ring of poly) {
        const a = new Float32Array(ring.length * 2);
        let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
        ring.forEach(([lon, lat], i) => {
          a[2 * i] = lon; a[2 * i + 1] = lat;
          if (lon < x0) x0 = lon; if (lon > x1) x1 = lon; if (lat < y0) y0 = lat; if (lat > y1) y1 = lat;
        });
        out.push({ a, box: [x0, y0, x1, y1], iso: ft.properties?.ISO_A2_EH || ft.properties?.ISO_A2 });
      }
    }
  }
  return out;
}

/** Couche des pays : terres (fill) puis frontières (stroke), anneaux hors vue ignorés. */
export function countriesLayer(rings, { fill, stroke, width = 0.75 }) {
  return (ctx, v) => {
    const west = v.lon(0), east = v.lon(v.w), north = v.lat(0), south = v.lat(v.h);
    const path = new Path2D();
    for (const r of rings) {
      const [x0, y0, x1, y1] = r.box;
      if (x1 < west || x0 > east || y1 < south || y0 > north) continue;
      const a = r.a;
      path.moveTo(v.x(a[0]), v.y(a[1]));
      for (let i = 2; i < a.length; i += 2) path.lineTo(v.x(a[i]), v.y(a[i + 1]));
      path.closePath();
    }
    if (fill) { ctx.fillStyle = fill(); ctx.fill(path, "evenodd"); }
    if (stroke) { ctx.strokeStyle = stroke(); ctx.lineWidth = width; ctx.stroke(path); }
  };
}

/** Index de survol : points projetés rangés par cellule d'écran, plus proche voisin dans un rayon. */
export class HitGrid {
  constructor(cell = 10) { this.cell = cell; this.map = new Map(); }
  clear() { this.map.clear(); }
  add(x, y, i) {
    const k = `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`;
    let b = this.map.get(k);
    if (!b) this.map.set(k, (b = []));
    b.push(x, y, i);
  }
  nearest(x, y, radius = 10) {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), n = Math.ceil(radius / this.cell);
    let best = -1, bd = radius * radius;
    for (let i = cx - n; i <= cx + n; i++) {
      for (let j = cy - n; j <= cy + n; j++) {
        const b = this.map.get(`${i},${j}`);
        if (!b) continue;
        for (let k = 0; k < b.length; k += 3) {
          const d = (b[k] - x) ** 2 + (b[k + 1] - y) ** 2;
          if (d <= bd) { bd = d; best = b[k + 2]; }
        }
      }
    }
    return best;
  }
}

/** « oklch(L% C H) » ou « oklch(L C H / a) » -> [L 0..1, C, H, a]. */
export function parseOklch(str) {
  const m = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%?))?\s*\)/.exec(str);
  if (!m) return [0.6, 0, 0, 1];
  const a = m[5] == null ? 1 : +m[5] / (m[6] ? 100 : 1);
  return [m[2] ? +m[1] / 100 : +m[1], +m[3], +m[4], a];
}

/** OKLCh -> sRGB 0..255 (écrêté). */
export function oklchToRgb([L, C, H]) {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => {
    x = Math.max(0, Math.min(1, x));
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  });
}

/** Couleur CSS d'un token oklch résolue en rgba(), utilisable par le canvas. */
export function rgba(str, alpha) {
  const c = parseOklch(str);
  const [r, g, b] = oklchToRgb(c);
  return `rgba(${r}, ${g}, ${b}, ${alpha ?? c[3]})`;
}

/** Rampe de 256 couleurs RGBA interpolées en OKLCh entre deux tokens (teinte par le plus court chemin). */
export function colorRamp(from, to, alpha = 1) {
  const a = parseOklch(from), b = parseOklch(to);
  let dh = b[2] - a[2];
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  const lut = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const [r, g, bl] = oklchToRgb([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + dh * t]);
    lut.set([r, g, bl, Math.round(alpha * 255)], 4 * i);
  }
  return lut;
}
