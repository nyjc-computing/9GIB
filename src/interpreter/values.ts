/** Runtime value model for 9GIB. Primitive scalars map onto JS values:
 *  INTEGER/REAL → number, CHAR/STRING → string, BOOLEAN → boolean, DATE → DateLiteral. */

import type { Expr, TypeDef, TypeExpr } from './ast';
import type { ExecEvent } from './events';
import { NGIBError, type Range } from './errors';

/** A date is kept as its written parts; equality/format are exact. */
export interface DateLiteral {
  day: number;
  month: number;
  year: number;
}

export function parseDateLiteral(text: string): DateLiteral {
  const [d, m, y] = text.split('/').map((s) => parseInt(s, 10));
  return { day: d, month: m, year: y };
}

export function formatDate(d: DateLiteral): string {
  const dd = String(d.day).padStart(2, '0');
  const mm = String(d.month).padStart(2, '0');
  return `${dd}/${mm}/${d.year}`;
}

export function isValidCalendarDate(d: DateLiteral): boolean {
  if (d.month < 1 || d.month > 12 || d.day < 1) return false;
  const daysInMonth = [31, isLeap(d.year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][d.month - 1];
  return d.day <= daysInMonth;
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export class EnumValue {
  constructor(
    readonly type: string, // canonical enum type name
    readonly index: number,
    readonly name: string, // canonical value name
  ) {}
}

export interface NGIBRecord {
  // canonical field name → value
  [field: string]: Value;
}

export interface NGIBObject {
  class: string; // canonical class name
  attrs: NGIBRecord;
}

export interface NGIBArray {
  dims: Array<{ lower: number; upper: number }>;
  elems: Value[]; // row-major
}

export class NGIBSet {
  members: Value[]; // primitives, deduped by setEqualsKey
  constructor(members: Value[]) {
    this.members = [];
    for (const m of members) if (!this.has(m)) this.members.push(m);
  }
  has(v: Value): boolean {
    return this.members.some((m) => setKey(m) === setKey(v));
  }
  union(other: NGIBSet): NGIBSet {
    return new NGIBSet([...this.members, ...other.members]);
  }
  intersect(other: NGIBSet): NGIBSet {
    return new NGIBSet(this.members.filter((m) => other.has(m)));
  }
  difference(other: NGIBSet): NGIBSet {
    return new NGIBSet(this.members.filter((m) => !other.has(m)));
  }
}

/** A pointer is a cell: variable, array element or record field — anything a
 *  `^x` can address or a BYREF parameter can alias. */
export class NGIBPointer {
  constructor(
    readonly get: () => Value,
    readonly set: (v: Value) => void,
  ) {}
}

export type Value =
  | number // INTEGER and REAL
  | string // CHAR and STRING
  | boolean
  | DateLiteral
  | EnumValue
  | NGIBArray
  | NGIBRecord
  | NGIBObject
  | NGIBSet
  | NGIBPointer
  | null; // uninitialized

export function typeName(v: Value): string {
  if (v === null) return 'nothing';
  if (typeof v === 'number') return Number.isInteger(v) ? 'INTEGER' : 'REAL';
  if (typeof v === 'string') return v.length === 1 ? 'CHAR' : 'STRING';
  if (typeof v === 'boolean') return 'BOOLEAN';
  if ('day' in v) return 'DATE';
  if (isEnum(v)) return v.type.toUpperCase();
  if ('dims' in v) return 'ARRAY';
  if ('class' in v) return String((v as NGIBObject).class).toUpperCase();
  if (v instanceof NGIBSet) return 'SET';
  if (v instanceof NGIBPointer) return 'POINTER';
  return 'RECORD';
}

export function isRealNumber(v: Value): v is number {
  return typeof v === 'number';
}

export function deepEquals(a: Value, b: Value): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' || typeof a === 'string' || typeof a === 'boolean') {
    return typeof b === typeof a && a === b;
  }
  if (isDate(a) && isDate(b)) {
    return a.day === b.day && a.month === b.month && a.year === b.year;
  }
  if (isEnum(a) && isEnum(b) && a.type === b.type) {
    return a.index === b.index;
  }
  if (isArray(a) && isArray(b)) {
    if (a.dims.length !== b.dims.length) return false;
    for (let i = 0; i < a.dims.length; i++) {
      if (a.dims[i].lower !== b.dims[i].lower || a.dims[i].upper !== b.dims[i].upper) return false;
    }
    return a.elems.every((e, i) => deepEquals(e, b.elems[i]));
  }
  if (a instanceof NGIBSet && b instanceof NGIBSet) {
    return a.members.length === b.members.length && a.members.every((m) => b.has(m));
  }
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every((k) => deepEquals(a[k], b[k]));
  }
  if (isInstance(a) && isInstance(b)) {
    if (a.class !== b.class) return false;
    return deepEquals(a.attrs, b.attrs);
  }
  if (a instanceof NGIBPointer || b instanceof NGIBPointer) return a === b;
  return a === b;
}

export function isRecord(v: Value): v is NGIBRecord {
  return v !== null && typeof v === 'object' && !('dims' in v) && !('class' in v) &&
    !('type' in v) && !('day' in v) && !(v instanceof NGIBSet) && !(v instanceof NGIBPointer);
}

export function isInstance(v: Value): v is NGIBObject {
  return v !== null && typeof v === 'object' && !isEnum(v) && 'class' in v && 'attrs' in v;
}

export function isArray(v: Value): v is NGIBArray {
  return v !== null && typeof v === 'object' && 'dims' in v && 'elems' in v;
}

export function isEnum(v: Value): v is EnumValue {
  return v instanceof EnumValue;
}

export function isDate(v: Value): v is DateLiteral {
  return v !== null && typeof v === 'object' && 'day' in v && 'month' in v && 'year' in v;
}

/** Human-readable rendering used by OUTPUT, the debugger and the REPL. */
export function displayValue(v: Value, depth = 0): string {
  if (v === null) return '—';
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isDate(v)) return formatDate(v);
  if (isEnum(v)) return v.name.toUpperCase();
  if (v instanceof NGIBSet) return `{${v.members.map((m) => displayValue(m)).join(', ')}}`;
  if (v instanceof NGIBPointer) return `→ ${depth < 2 ? displayValue(v.get(), depth + 1) : '…'}`;
  if (isArray(v)) {
    if (v.dims.length === 1) {
      const items: string[] = [];
      for (let i = v.dims[0].lower; i <= v.dims[0].upper; i++) {
        items.push(displayValue(v.elems[i - v.dims[0].lower], depth + 1));
      }
      return `[${items.join(', ')}]`;
    }
    // 2D: one row per line, nested call keeps depth guard
    if (depth >= 1) return '[…]';
    const rows: string[] = [];
    const [d0, d1] = v.dims;
    for (let r = d0.lower; r <= d0.upper; r++) {
      const cells: string[] = [];
      for (let c = d1.lower; c <= d1.upper; c++) {
        const idx = (r - d0.lower) * (d1.upper - d1.lower + 1) + (c - d1.lower);
        cells.push(displayValue(v.elems[idx], depth + 1));
      }
      rows.push(cells.join('  '));
    }
    return `\n${rows.join('\n')}`;
  }
  if (isInstance(v)) {
    const entries = Object.entries(v.attrs).map(([k, val]) => `${k} = ${displayValue(val, depth + 1)}`);
    return `${v.class.toUpperCase()} { ${entries.join(', ')} }`;
  }
  if (isRecord(v)) {
    const entries = Object.entries(v).map(([k, val]) => `${k} = ${displayValue(val, depth + 1)}`);
    return `{ ${entries.join(', ')} }`;
  }
  return String(v);
}

/** OUTPUT renders REALs like pseudocode would: no trailing .0 for integral
 *  REALs comes from the value; JS numbers already print 5 not 5.0. */
export function formatNumber(n: number): string {
  return String(n);
}

/** Supplies user types (raw TypeDef) and evaluates array bounds (the evaluator
 *  passes a bound evaluator that can step/env-lookup). */
export interface TypeResolver {
  lookupUserType(name: string): TypeDef | undefined;
  evalBound(e: Expr): Generator<ExecEvent, number>;
}

/** A freshly-declared variable's value, derived from its declared type.
 *  Generator so array-bound expressions can involve evaluation events. */
export function* defaultValueFor(
  type: TypeExpr | TypeDef,
  range: Range,
  resolver: TypeResolver,
): Generator<ExecEvent, Value> {
  // TypeDef shapes (user-defined types)
  if (type.kind === 'Enum') return null;
  if (type.kind === 'Pointer') return null;
  if (type.kind === 'SetOf') return new NGIBSet([]);
  if (type.kind === 'Record') {
    const rec: Record<string, Value> = {};
    for (const f of type.fields) {
      rec[f.name] = yield* defaultValueFor(f.type, range, resolver);
    }
    return rec;
  }

  // TypeExpr shapes
  switch (type.kind) {
    case 'TypeRef': {
      switch (type.name) {
        case 'integer': return 0;
        case 'real': return 0.0;
        case 'char': return '';
        case 'string': return '';
        case 'boolean': return false;
        case 'date': return { day: 1, month: 1, year: 1900 };
        default: {
          const t = resolver.lookupUserType(type.name);
          if (!t) {
            throw new NGIBError('runtime', 'unknown-identifier', `Unknown type "${type.name}"`, range);
          }
          return yield* defaultValueFor(t, range, resolver);
        }
      }
    }
    case 'ArrayType': {
      const dims: Array<{ lower: number; upper: number }> = [];
      for (const d of type.dims) {
        const lower = d.lower ? Math.trunc(yield* resolver.evalBound(d.lower)) : 1;
        const upper = Math.trunc(yield* resolver.evalBound(d.upper));
        dims.push({ lower, upper });
      }
      const elemCount = dims.reduce((acc, d) => acc * (d.upper - d.lower + 1), 1);
      const elem = yield* defaultValueFor(type.elem, range, resolver);
      return { dims, elems: new Array(elemCount).fill(elem) };
    }
    case 'SetType':
      return new NGIBSet([]);
    case 'PointerType':
      return null;
  }
}

function setKey(v: Value): string {
  return displayValue(v);
}
