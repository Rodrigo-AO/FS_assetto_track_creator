/**
 * Escritor mínimo de MAT (formato 5) para los tests: vectores double, texto y estructuras 1×1, con
 * o sin compresión, como los que guarda MATLAB con `save`.
 */
import { zlibSync } from 'fflate';

export type MatInput = number[] | string | { readonly [field: string]: MatInput };

const MI_INT8 = 1;
const MI_UINT16 = 4;
const MI_INT32 = 5;
const MI_UINT32 = 6;
const MI_DOUBLE = 9;
const MI_MATRIX = 14;
const MI_COMPRESSED = 15;

class Bytes {
  private readonly parts: Uint8Array[] = [];
  push(b: Uint8Array): void {
    this.parts.push(b);
  }
  concat(): Uint8Array {
    const out = new Uint8Array(this.parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of this.parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

/** Elemento con etiqueta de 8 bytes y relleno a 8. */
function element(type: number, data: Uint8Array): Uint8Array {
  const padded = Math.ceil(data.length / 8) * 8;
  const out = new Uint8Array(8 + padded);
  const view = new DataView(out.buffer);
  view.setUint32(0, type, true);
  view.setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

const int32s = (values: number[]): Uint8Array => {
  const b = new Uint8Array(values.length * 4);
  const v = new DataView(b.buffer);
  values.forEach((x, i) => v.setInt32(i * 4, x, true));
  return b;
};

function matrix(name: string, value: MatInput): Uint8Array {
  const body = new Bytes();
  const flags = new Uint8Array(8);
  const isStruct = typeof value === 'object' && !Array.isArray(value);
  const cls = typeof value === 'string' ? 4 : isStruct ? 2 : 6;
  new DataView(flags.buffer).setUint32(0, cls, true);
  body.push(element(MI_UINT32, flags));
  const dims = typeof value === 'string' ? [1, value.length] : isStruct ? [1, 1] : [1, value.length];
  body.push(element(MI_INT32, int32s(dims)));
  body.push(element(MI_INT8, new TextEncoder().encode(name)));
  if (typeof value === 'string') {
    const b = new Uint8Array(value.length * 2);
    const v = new DataView(b.buffer);
    [...value].forEach((c, i) => v.setUint16(i * 2, c.charCodeAt(0), true));
    body.push(element(MI_UINT16, b));
  } else if (Array.isArray(value)) {
    const b = new Uint8Array(value.length * 8);
    const v = new DataView(b.buffer);
    value.forEach((x, i) => v.setFloat64(i * 8, x, true));
    body.push(element(MI_DOUBLE, b));
  } else {
    const names = Object.keys(value);
    const len = 32;
    body.push(element(MI_INT32, int32s([len])));
    const nameBytes = new Uint8Array(names.length * len);
    names.forEach((n, i) => nameBytes.set(new TextEncoder().encode(n), i * len));
    body.push(element(MI_INT8, nameBytes));
    for (const n of names) body.push(matrix('', value[n]));
  }
  return element(MI_MATRIX, body.concat());
}

/** Archivo .mat con las variables dadas. */
export function writeMat(vars: Readonly<Record<string, MatInput>>, compress = true): Uint8Array {
  const out = new Bytes();
  const header = new Uint8Array(128).fill(32);
  header.set(new TextEncoder().encode('MATLAB 5.0 MAT-file, Platform: PCWIN64, Created by: tests'));
  header[124] = 0x00;
  header[125] = 0x01;
  header[126] = 'I'.charCodeAt(0);
  header[127] = 'M'.charCodeAt(0);
  out.push(header);
  for (const [name, value] of Object.entries(vars)) {
    const m = matrix(name, value);
    if (!compress) {
      out.push(m);
      continue;
    }
    const z = zlibSync(m);
    const tag = new Uint8Array(8);
    new DataView(tag.buffer).setUint32(0, MI_COMPRESSED, true);
    new DataView(tag.buffer).setUint32(4, z.length, true);
    out.push(tag);
    out.push(z);
  }
  return out.concat();
}
