/**
 * Lector mínimo de archivos MAT de MATLAB (formato 5, el de `save` por defecto hasta `-v7`).
 * Lee matrices numéricas reales, texto y estructuras; con o sin compresión (miCOMPRESSED, zlib).
 * Los MAT -v7.3 son HDF5 y no se leen: hay que guardarlos con `save(..., '-v7')`.
 */
import { unzlibSync } from 'fflate';

export type MatValue =
  | { readonly kind: 'numeric'; readonly dims: readonly number[]; readonly data: Float64Array }
  | { readonly kind: 'char'; readonly dims: readonly number[]; readonly text: string }
  | { readonly kind: 'struct'; readonly dims: readonly number[]; readonly fields: Readonly<Record<string, MatValue>> }
  | { readonly kind: 'unsupported'; readonly dims: readonly number[]; readonly className: string };

export class MatFileError extends Error {}

const HEADER_BYTES = 128;

// Tipos de dato (miXXX) y clases de matriz (mxXXX_CLASS) del formato 5.
const MI = { INT8: 1, UINT8: 2, INT16: 3, UINT16: 4, INT32: 5, UINT32: 6, SINGLE: 7, DOUBLE: 9, INT64: 12, UINT64: 13, MATRIX: 14, COMPRESSED: 15, UTF8: 16, UTF16: 17, UTF32: 18 } as const;
const MX_CLASS: Record<number, string> = {
  1: 'cell', 2: 'struct', 3: 'object', 4: 'char', 5: 'sparse', 6: 'double', 7: 'single',
  8: 'int8', 9: 'uint8', 10: 'int16', 11: 'uint16', 12: 'int32', 13: 'uint32', 14: 'int64', 15: 'uint64',
};
const MX_CHAR = 4;
const MX_STRUCT = 2;
const isNumericClass = (c: number): boolean => c >= 6 && c <= 15;
const FLAG_COMPLEX = 0x0800;

interface Element {
  readonly type: number;
  readonly bytes: number;
  /** Inicio de los datos. */
  readonly data: number;
  /** Inicio del siguiente elemento (alineado a 8 bytes). */
  readonly next: number;
}

class Reader {
  constructor(
    private readonly view: DataView,
    private readonly le: boolean,
  ) {}

  get length(): number {
    return this.view.byteLength;
  }

  element(offset: number): Element {
    if (offset + 8 > this.view.byteLength) throw new MatFileError('El archivo .mat está cortado.');
    const first = this.view.getUint32(offset, this.le);
    // Elemento pequeño: tipo y tamaño en los 4 primeros bytes y los datos en los 4 siguientes.
    if (first >>> 16 !== 0) return { type: first & 0xffff, bytes: first >>> 16, data: offset + 4, next: offset + 8 };
    const bytes = this.view.getUint32(offset + 4, this.le);
    const end = offset + 8 + bytes;
    if (end > this.view.byteLength) throw new MatFileError('El archivo .mat está cortado.');
    // Los datos comprimidos no van rellenados a 8 bytes.
    return { type: first, bytes, data: offset + 8, next: first === MI.COMPRESSED ? end : offset + 8 + Math.ceil(bytes / 8) * 8 };
  }

  numbers(e: Element): Float64Array {
    const v = this.view;
    const size = ({ [MI.INT8]: 1, [MI.UINT8]: 1, [MI.INT16]: 2, [MI.UINT16]: 2, [MI.INT32]: 4, [MI.UINT32]: 4, [MI.SINGLE]: 4, [MI.DOUBLE]: 8, [MI.INT64]: 8, [MI.UINT64]: 8, [MI.UTF8]: 1, [MI.UTF16]: 2, [MI.UTF32]: 4 } as Record<number, number>)[e.type];
    if (!size) throw new MatFileError(`Tipo de dato ${e.type} no soportado en el .mat.`);
    const n = Math.floor(e.bytes / size);
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const o = e.data + i * size;
      switch (e.type) {
        case MI.INT8: out[i] = v.getInt8(o); break;
        case MI.UINT8: case MI.UTF8: out[i] = v.getUint8(o); break;
        case MI.INT16: out[i] = v.getInt16(o, this.le); break;
        case MI.UINT16: case MI.UTF16: out[i] = v.getUint16(o, this.le); break;
        case MI.INT32: out[i] = v.getInt32(o, this.le); break;
        case MI.UINT32: case MI.UTF32: out[i] = v.getUint32(o, this.le); break;
        case MI.SINGLE: out[i] = v.getFloat32(o, this.le); break;
        case MI.DOUBLE: out[i] = v.getFloat64(o, this.le); break;
        case MI.INT64: out[i] = Number(v.getBigInt64(o, this.le)); break;
        case MI.UINT64: out[i] = Number(v.getBigUint64(o, this.le)); break;
      }
    }
    return out;
  }

  ascii(e: Element): string {
    let s = '';
    for (let i = 0; i < e.bytes; i++) {
      const c = this.view.getUint8(e.data + i);
      if (c === 0) break;
      s += String.fromCharCode(c);
    }
    return s;
  }

  /** Lee un miMATRIX (sin su etiqueta): nombre y valor. */
  matrix(e: Element): { name: string; value: MatValue } {
    if (e.bytes === 0) return { name: '', value: { kind: 'unsupported', dims: [0, 0], className: 'empty' } };
    const flags = this.element(e.data);
    const flagWord = this.view.getUint32(flags.data, this.le);
    const mxClass = flagWord & 0xff;
    const dimsEl = this.element(flags.next);
    const dims = Array.from(this.numbers(dimsEl));
    const nameEl = this.element(dimsEl.next);
    const name = this.ascii(nameEl);
    let p = nameEl.next;
    const className = MX_CLASS[mxClass] ?? `clase ${mxClass}`;

    if (isNumericClass(mxClass)) {
      if (flagWord & FLAG_COMPLEX) return { name, value: { kind: 'unsupported', dims, className: `${className} complejo` } };
      const real = this.element(p);
      return { name, value: { kind: 'numeric', dims, data: this.numbers(real) } };
    }
    if (mxClass === MX_CHAR) {
      const codes = this.numbers(this.element(p));
      return { name, value: { kind: 'char', dims, text: String.fromCharCode(...codes) } };
    }
    if (mxClass === MX_STRUCT) {
      const lenEl = this.element(p);
      const fieldLength = this.numbers(lenEl)[0];
      const namesEl = this.element(lenEl.next);
      const fieldNames: string[] = [];
      for (let o = 0; o + fieldLength <= namesEl.bytes; o += fieldLength) {
        fieldNames.push(this.ascii({ ...namesEl, data: namesEl.data + o, bytes: fieldLength }));
      }
      p = namesEl.next;
      // Solo la primera estructura de un arreglo de estructuras (los circuitos son 1×1).
      const fields: Record<string, MatValue> = {};
      for (const field of fieldNames) {
        const sub = this.element(p);
        fields[field] = this.matrix(sub).value;
        p = sub.next;
      }
      return { name, value: { kind: 'struct', dims, fields } };
    }
    return { name, value: { kind: 'unsupported', dims, className } };
  }
}

/** Variables de un archivo MAT (formato 5) por nombre. */
export function readMatFile(bytes: Uint8Array): Record<string, MatValue> {
  if (bytes.length < HEADER_BYTES) throw new MatFileError('El archivo es demasiado pequeño para ser un .mat.');
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, 116));
  if (!header.startsWith('MATLAB')) throw new MatFileError('El archivo no es un .mat de MATLAB.');
  if (header.startsWith('MATLAB 7.3') ||(bytes.length > 520 && String.fromCharCode(...bytes.subarray(513, 516)) === 'HDF')) {
    throw new MatFileError("Es un .mat -v7.3 (HDF5), que no se puede leer: guárdalo en MATLAB con save(..., '-v7').");
  }
  const endian = String.fromCharCode(bytes[126], bytes[127]);
  if (endian !== 'IM' && endian !== 'MI') throw new MatFileError('Cabecera del .mat no válida.');
  const le = endian === 'IM';

  const top = new Reader(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), le);
  const vars: Record<string, MatValue> = {};
  let offset = HEADER_BYTES;
  while (offset + 8 <= top.length) {
    const e = top.element(offset);
    if (e.type === MI.COMPRESSED) {
      let inflated: Uint8Array;
      try {
        inflated = unzlibSync(bytes.subarray(e.data, e.data + e.bytes));
      } catch {
        throw new MatFileError('No se pudo descomprimir una variable del .mat.');
      }
      const inner = new Reader(new DataView(inflated.buffer, inflated.byteOffset, inflated.byteLength), le);
      const ie = inner.element(0);
      if (ie.type === MI.MATRIX) {
        const { name, value } = inner.matrix(ie);
        if (name) vars[name] = value;
      }
    } else if (e.type === MI.MATRIX) {
      const { name, value } = top.matrix(e);
      if (name) vars[name] = value;
    }
    offset = e.next;
  }
  return vars;
}
