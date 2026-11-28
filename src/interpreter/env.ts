import type { TypeExpr, Visibility } from './ast';
import { NGIBError, type Range } from './errors';
import { type Value } from './values';

export interface VariableInfo {
  name: string; // canonical lower-case
  display: string;
  value: Value;
  declaredType?: TypeExpr;
  kind: 'var' | 'const';
  /** BYREF parameter: reads/writes delegate to the caller's cell. */
  alias?: import('./values').NGIBPointer;
}

export interface FunctionInfo {
  name: string;
  display: string;
  params: import('./ast').Param[];
  returnType?: TypeExpr;
  body: import('./ast').Stmt[];
  kind: 'procedure' | 'function';
  /** For methods: the defining class. */
  ownerClass?: string;
  visibility: Visibility;
}

export interface ClassInfo {
  name: string;
  superName: string | null;
  /** Canonical member name → definition. */
  members: Map<string, import('./ast').ClassMember>;
  displayNames: Map<string, string>;
}

export interface TypeInfo {
  name: string;
  def: import('./ast').TypeDef;
}

/** One activation frame. Globals live in the root frame; procedures get a
 *  child frame whose parent is the root (globals visible, enclosing locals
 *  are not — subprograms cannot see the caller's locals). */
export class Env {
  vars = new Map<string, VariableInfo>();
  routines = new Map<string, FunctionInfo>();
  classes = new Map<string, ClassInfo>();
  types = new Map<string, TypeInfo>();
  parent: Env | null;
  /** Set when this frame is a method invocation — bare identifiers fall back
   *  to this object's attributes. */
  thisObj: import('./values').NGIBObject | null = null;
  /** The class whose method is executing (for PRIVATE access checks). */
  definingClass: string | null = null;

  constructor(parent: Env | null = null) {
    this.parent = parent;
  }

  isGlobal(): boolean {
    return this.parent === null;
  }

  root(): Env {
    let e: Env = this;
    while (e.parent) e = e.parent;
    return e;
  }

  // ---- variables -------------------------------------------------------

  declareVar(info: VariableInfo, _range: Range): void {
    this.vars.set(info.name, info);
  }

  /** Find the env that directly holds `name` (own frame first, then globals —
   *  but not the caller's locals: chain is root→frame, so parent-walk == globals). */
  findVarEnv(name: string): Env | null {
    let e: Env | null = this;
    while (e) {
      if (e.vars.has(name)) return e;
      e = e.parent;
    }
    return null;
  }

  lookupVar(name: string, range: Range): VariableInfo {
    const env = this.findVarEnv(name);
    if (!env) {
      throw new NGIBError('runtime', 'unknown-identifier', `"${name}" has not been assigned a value`, range);
    }
    return env.vars.get(name)!;
  }

  /** Current value of a variable, following BYREF aliases. */
  varValue(name: string, range: Range): Value {
    const info = this.lookupVar(name, range);
    return info.alias ? info.alias.get() : info.value;
  }

  /** Assign to an existing variable in the nearest scope that has it; create
   *  in the current scope if undeclared (dynamic mode). */
  assignVar(name: string, value: Value, range: Range): void {
    const env = this.findVarEnv(name);
    if (!env) {
      this.vars.set(name, { name, display: name, value, kind: 'var' });
      return;
    }
    const info = env.vars.get(name)!;
    if (info.kind === 'const') {
      throw new NGIBError('runtime', 'const-assign', `"${info.display}" is a CONSTANT and cannot be reassigned`, range);
    }
    if (info.alias) info.alias.set(value);
    else info.value = value;
  }

  // ---- routines / types / classes --------------------------------------

  findRoutine(name: string): FunctionInfo | null {
    let e: Env | null = this;
    while (e) {
      const r = e.routines.get(name);
      if (r) return r;
      e = e.parent;
    }
    return null;
  }

  findType(name: string): TypeInfo | null {
    let e: Env | null = this;
    while (e) {
      const t = e.types.get(name);
      if (t) return t;
      e = e.parent;
    }
    return null;
  }

  findClass(name: string): ClassInfo | null {
    let e: Env | null = this;
    while (e) {
      const c = e.classes.get(name);
      if (c) return c;
      e = e.parent;
    }
    return null;
  }
}
