// Lecteur Arrow IPC minimal (format fichier) : colonnes primitives entières ou flottantes, sans valeurs nulles,
// sans dictionnaire ni compression. Suffit pour static/osm_wind_turbines.pbf (lat, lon int32 x 1e6, power float32 W)
// et évite d'embarquer apache-arrow (170 Ko). Toute autre forme lève une erreur explicite.

// Lecture FlatBuffers : table = décalage vers sa vtable ; champ absent = valeur par défaut.
class FB {
  constructor(dv, base) { this.dv = dv; this.base = base; }
  root() { return this.base + this.dv.getUint32(this.base, true); }
  field(t, i) {
    const vt = t - this.dv.getInt32(t, true);
    const size = this.dv.getUint16(vt, true);
    const o = 4 + 2 * i;
    return o < size ? this.dv.getUint16(vt + o, true) : 0;
  }
  u8(t, i, d = 0) { const o = this.field(t, i); return o ? this.dv.getUint8(t + o) : d; }
  i16(t, i, d = 0) { const o = this.field(t, i); return o ? this.dv.getInt16(t + o, true) : d; }
  i32(t, i, d = 0) { const o = this.field(t, i); return o ? this.dv.getInt32(t + o, true) : d; }
  i64(t, i, d = 0) { const o = this.field(t, i); return o ? Number(this.dv.getBigInt64(t + o, true)) : d; }
  bool(t, i) { return this.u8(t, i) === 1; }
  ref(t, i) { const o = this.field(t, i); return o ? t + o + this.dv.getUint32(t + o, true) : 0; }
  vec(t, i) { const v = this.ref(t, i); return v ? { len: this.dv.getUint32(v, true), at: v + 4 } : { len: 0, at: 0 }; }
  str(t, i) {
    const v = this.ref(t, i);
    if (!v) return "";
    return new TextDecoder().decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + v + 4, this.dv.getUint32(v, true)));
  }
}

const HEADER = { Schema: 1, RecordBatch: 3 };
const TYPE = { Int: 2, FloatingPoint: 3 };

/** ArrayBuffer d'un fichier Arrow -> { nom: TypedArray } (lots concaténés). */
export function readArrow(buf) {
  const dv = new DataView(buf);
  const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 6));
  if (magic !== "ARROW1") throw new Error("fichier Arrow attendu");
  let pos = 8;
  let fields = null;
  const parts = [];
  while (pos + 8 <= buf.byteLength) {
    let len = dv.getInt32(pos, true);
    pos += 4;
    if (len === -1) { len = dv.getInt32(pos, true); pos += 4; } // marqueur de continuation
    if (len === 0) break; // fin de flux
    const fb = new FB(dv, pos);
    const msg = fb.root();
    const kind = fb.u8(msg, 1);
    const header = fb.ref(msg, 2);
    const bodyLen = fb.i64(msg, 3);
    const body = pos + len;
    if (kind === HEADER.Schema) {
      const fv = fb.vec(header, 1);
      fields = [];
      for (let k = 0; k < fv.len; k++) {
        const f = fv.at + 4 * k + dv.getUint32(fv.at + 4 * k, true);
        const tt = fb.u8(f, 2), t = fb.ref(f, 3);
        if (fb.ref(f, 4)) throw new Error("colonnes à dictionnaire non prises en charge");
        let ctor;
        if (tt === TYPE.Int) {
          const bits = fb.i32(t, 0), signed = fb.bool(t, 1);
          ctor = { 8: signed ? Int8Array : Uint8Array, 16: signed ? Int16Array : Uint16Array, 32: signed ? Int32Array : Uint32Array }[bits];
        } else if (tt === TYPE.FloatingPoint) {
          ctor = { 1: Float32Array, 2: Float64Array }[fb.i16(t, 0)];
        }
        if (!ctor) throw new Error(`type de colonne non pris en charge : ${fb.str(f, 0)}`);
        fields.push({ name: fb.str(f, 0), ctor });
      }
    } else if (kind === HEADER.RecordBatch) {
      if (!fields) throw new Error("lot avant le schéma");
      if (fb.ref(header, 3)) throw new Error("lots compressés non pris en charge");
      const n = fb.i64(header, 0);
      const nodes = fb.vec(header, 1), bufs = fb.vec(header, 2);
      const cols = fields.map((fd, k) => {
        const nulls = Number(dv.getBigInt64(nodes.at + 16 * k + 8, true));
        if (nulls) throw new Error(`valeurs nulles dans ${fd.name}`);
        const b = bufs.at + 16 * (2 * k + 1); // tampons : validité puis données, par colonne
        const off = Number(dv.getBigInt64(b, true));
        // Copie : l'alignement du tampon dans le fichier n'est pas garanti pour le TypedArray.
        return new fd.ctor(buf.slice(body + off, body + off + n * fd.ctor.BYTES_PER_ELEMENT));
      });
      parts.push(cols);
    }
    pos = body + bodyLen;
  }
  if (!fields) throw new Error("schéma Arrow absent");
  const out = {};
  fields.forEach((fd, k) => {
    const total = parts.reduce((s, p) => s + p[k].length, 0);
    const a = new fd.ctor(total);
    let at = 0;
    for (const p of parts) { a.set(p[k], at); at += p[k].length; }
    out[fd.name] = a;
  });
  return out;
}
