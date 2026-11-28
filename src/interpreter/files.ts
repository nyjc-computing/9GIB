import { NGIBError, type Range } from './errors';
import { type Value, isDate, isEnum, isArray, isRecord, isInstance, EnumValue, NGIBSet, displayValue } from './values';

/** A single open file handle. Text files and RANDOM files share the same
 *  line-based storage; RANDOM mode addresses records by index. */
interface OpenHandle {
  name: string;
  mode: 'read' | 'write' | 'append' | 'random';
  cursor: number;
}

export interface StoredFile {
  /** Lines for text files; record slots for RANDOM files (null = empty slot). */
  lines: string[];
}

/** Synchronous in-memory virtual filesystem. The app layer persists
 *  `contents` to IndexedDB between runs (load before run, flush after). */
export class FileStore {
  contents = new Map<string, StoredFile>();
  private open = new Map<string, OpenHandle>();

  reset(): void {
    this.open.clear();
  }

  private key(name: string): string {
    return name;
  }

  openFile(nameExpr: string, mode: 'read' | 'write' | 'append' | 'random', range: Range): void {
    const name = nameExpr;
    const k = this.key(name);
    if (this.open.has(k)) {
      throw new NGIBError('runtime', 'file-error', `"${name}" is already open`, range);
    }
    let file = this.contents.get(k);
    if (!file) {
      if (mode === 'read') {
        throw new NGIBError('runtime', 'file-error', `Cannot open "${name}" for READ — no such file`, range);
      }
      file = { lines: [] };
      this.contents.set(k, file);
    }
    if (mode === 'write') {
      file.lines = []; // WRITE discards existing data
    }
    const cursor = mode === 'append' ? file.lines.length : 0;
    this.open.set(k, { name, mode, cursor });
  }

  private handle(name: string, modes: Array<OpenHandle['mode']>, range: Range): OpenHandle {
    const h = this.open.get(this.key(name));
    if (!h) {
      throw new NGIBError('runtime', 'file-error', `"${name}" is not open — OPENFILE it first`, range);
    }
    if (!modes.includes(h.mode)) {
      throw new NGIBError(
        'runtime',
        'file-error',
        `"${name}" is open for ${h.mode.toUpperCase()} — this operation needs ${modes.map((m) => m.toUpperCase()).join(' or ')}`,
        range,
      );
    }
    return h;
  }

  readFile(name: string, range: Range): string {
    const h = this.handle(name, ['read'], range);
    const file = this.contents.get(this.key(name))!;
    if (h.cursor >= file.lines.length) {
      throw new NGIBError('runtime', 'file-error', `No more lines to read from "${name}" (EOF)`, range);
    }
    return file.lines[h.cursor++];
  }

  writeFile(name: string, line: string, range: Range): void {
    const h = this.handle(name, ['write', 'append'], range);
    const file = this.contents.get(this.key(name))!;
    file.lines.splice(h.cursor, h.cursor < file.lines.length ? 1 : 0, line);
    h.cursor++;
  }

  closeFile(name: string, range: Range): void {
    if (!this.open.delete(this.key(name))) {
      throw new NGIBError('runtime', 'file-error', `"${name}" is not open`, range);
    }
  }

  seek(name: string, address: number, range: Range): void {
    const h = this.handle(name, ['random'], range);
    if (address < 0) {
      throw new NGIBError('runtime', 'file-error', `SEEK address must be ≥ 0`, range);
    }
    h.cursor = Math.trunc(address);
  }

  getRecord(name: string, range: Range): string | null {
    const h = this.handle(name, ['random'], range);
    const file = this.contents.get(this.key(name))!;
    if (h.cursor >= file.lines.length || h.cursor < 0) return null;
    return file.lines[h.cursor];
  }

  putRecord(name: string, serialized: string, range: Range): void {
    const h = this.handle(name, ['random'], range);
    const k = this.key(name);
    const file = this.contents.get(k)!;
    while (file.lines.length <= h.cursor) file.lines.push('');
    file.lines[h.cursor] = serialized;
    h.cursor++;
  }

  eof(name: string, range: Range): boolean {
    const h = this.handle(name, ['read'], range);
    const file = this.contents.get(this.key(name))!;
    return h.cursor >= file.lines.length;
  }
}

// ---- record (de)serialization for RANDOM files ---------------------------

export function serializeValue(v: Value): string {
  return JSON.stringify(toJSONable(v));
}

function toJSONable(v: Value): unknown {
  if (v === null) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v;
  if (isDate(v)) return { __date: [v.day, v.month, v.year] };
  if (isEnum(v)) return { __enum: [v.type, v.index, v.name] };
  if (isArray(v)) return { __array: { dims: v.dims, elems: v.elems.map(toJSONable) } };
  if (isRecord(v)) {
    const fields: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) fields[k] = toJSONable(val);
    return { __record: fields };
  }
  if (isInstance(v)) {
    const attrs: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v.attrs)) attrs[k] = toJSONable(val);
    return { __object: { class: v.class, attrs } };
  }
  if (v instanceof NGIBSet) return { __set: v.members.map(toJSONable) };
  return displayValue(v); // pointers etc. degrade to text
}

export function deserializeValue(s: string): Value {
  if (s === '' || s === 'null') return null;
  return fromJSONable(JSON.parse(s));
}

function fromJSONable(j: unknown): Value {
  if (j === null) return null;
  if (typeof j === 'number' || typeof j === 'boolean' || typeof j === 'string') return j;
  const obj = j as Record<string, unknown>;
  if ('__date' in obj) {
    const [day, month, year] = obj.__date as number[];
    return { day, month, year };
  }
  if ('__enum' in obj) {
    const [type, index, name] = obj.__enum as [string, number, string];
    return new EnumValue(type, index, name);
  }
  if ('__array' in obj) {
    const a = obj.__array as { dims: Array<{ lower: number; upper: number }>; elems: unknown[] };
    return { dims: a.dims, elems: a.elems.map(fromJSONable) };
  }
  if ('__record' in obj) {
    const out: Record<string, Value> = {};
    for (const [k, val] of Object.entries(obj.__record as Record<string, unknown>)) {
      out[k] = fromJSONable(val);
    }
    return out;
  }
  if ('__object' in obj) {
    const o = obj.__object as { class: string; attrs: Record<string, unknown> };
    const attrs: Record<string, Value> = {};
    for (const [k, val] of Object.entries(o.attrs)) attrs[k] = fromJSONable(val);
    return { class: o.class, attrs };
  }
  if ('__set' in obj) {
    return new NGIBSet((obj.__set as unknown[]).map(fromJSONable));
  }
  return null;
}
