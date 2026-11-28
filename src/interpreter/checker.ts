import type { Expr, Stmt, TypeExpr, TypeDef } from './ast';
import type { Range } from './errors';

/** Individual strictness checks — each can be toggled independently (settings
 *  panel / future STRICT keyword). */
export interface StrictFlags {
  /** Read/write of an identifier never declared (DECLARE/CONSTANT/param/FOR). */
  undeclared: boolean;
  /** Static inference says the assigned expression's type disagrees with the
   *  declared variable type. */
  typeMismatch: boolean;
  /** CONSTANT initialiser is not a literal. */
  constLiteral: boolean;
  /** BYREF argument is not a plain variable. */
  byrefArg: boolean;
  /** REAL assigned to INTEGER-declared variable (narrowing). */
  narrowing: boolean;
}

export const DEFAULT_STRICT_FLAGS: StrictFlags = {
  undeclared: true,
  typeMismatch: true,
  constLiteral: true,
  byrefArg: true,
  narrowing: true,
};

export interface StrictCheckMeta {
  key: keyof StrictFlags;
  label: string;
  description: string;
}

export const STRICT_CHECKS: StrictCheckMeta[] = [
  { key: 'undeclared', label: 'Undeclared variables', description: 'Flag identifiers used without DECLARE, CONSTANT or parameters' },
  { key: 'typeMismatch', label: 'Declared-type mismatches', description: 'Assignments whose expression does not match the declared type' },
  { key: 'narrowing', label: 'REAL → INTEGER narrowing', description: 'Assigning a possibly-fractional value to an INTEGER variable' },
  { key: 'constLiteral', label: 'CONSTANT literals only', description: 'CONSTANT values must be literals, per the guide' },
  { key: 'byrefArg', label: 'BYREF arguments', description: 'BYREF parameters must receive plain variables' },
];

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  hint?: string;
  range: Range;
  /** Stable machine code (e.g. "undeclared", "type-mismatch"). */
  code: string;
}

interface VarInfo {
  type: TypeExpr | null;
  isConst: boolean;
}

class Scope {
  vars = new Map<string, VarInfo>();
  routines = new Set<string>();
  enumValues = new Map<string, string>(); // value name → enum type
  types = new Map<string, TypeDef>();
  parent: Scope | null;

  constructor(parent: Scope | null = null) {
    this.parent = parent;
  }

  lookup(name: string): VarInfo | null {
    let s: Scope | null = this;
    while (s) {
      const v = s.vars.get(name);
      if (v) return v;
      s = s.parent;
    }
    return null;
  }

  hasRoutine(name: string): boolean {
    let s: Scope | null = this;
    while (s) {
      if (s.routines.has(name)) return true;
      s = s.parent;
    }
    return false;
  }

  lookupEnumValue(name: string): string | null {
    let s: Scope | null = this;
    while (s) {
      const t = s.enumValues.get(name);
      if (t) return t;
      s = s.parent;
    }
    return null;
  }
}

const BUILTIN_FUNCS = new Set(['LEFT', 'RIGHT', 'MID', 'LENGTH', 'LCASE', 'UCASE', 'INT', 'RAND', 'EOF']);
const BUILTIN_PROCS = new Set(['BEEP']);
const PRIMITIVES = new Set(['integer', 'real', 'char', 'string', 'boolean', 'date']);

export function checkProgram(program: Stmt, flags: StrictFlags): Diagnostic[] {
  const diags: Diagnostic[] = [];
  if (program.kind !== 'Program') return diags;
  const global = new Scope();
  walkStatements(program.body, global, flags, diags);
  return diags;
}

function add(diags: Diagnostic[], flags: StrictFlags, key: keyof StrictFlags, d: Omit<Diagnostic, 'range'> & { range: Range }): void {
  if (!flags[key]) return;
  diags.push(d);
}

function walkStatements(stmts: Stmt[], scope: Scope, flags: StrictFlags, diags: Diagnostic[]): void {
  // Pre-register routines and types so forward references inside bodies resolve.
  for (const s of stmts) {
    switch (s.kind) {
      case 'ProcedureDef':
      case 'FunctionDef':
        scope.routines.add(s.name);
        break;
      case 'TypeDef':
        scope.types.set(s.name, s.def);
        if (s.def.kind === 'Enum') {
          for (const v of s.def.values) scope.enumValues.set(v, s.name);
        }
        break;
      case 'ClassDef':
        scope.routines.add(s.name);
        break;
    }
  }
  for (const s of stmts) {
    walkStatement(s, scope, flags, diags);
  }
}

function walkStatement(s: Stmt, scope: Scope, flags: StrictFlags, diags: Diagnostic[]): void {
  switch (s.kind) {
    case 'VarDecl': {
      for (const n of s.names) {
        scope.vars.set(n.name, { type: s.type, isConst: false });
      }
      break;
    }
    case 'ConstDecl': {
      // literal check
      if (!isLiteralExpr(s.value)) {
        add(diags, flags, 'constLiteral', {
          severity: 'warning',
          message: `CONSTANT ${s.display} should be set to a literal value`,
          hint: 'The guide: "Only literals can be used as the value of a constant."',
          range: s.value.range,
          code: 'const-literal',
        });
      }
      scope.vars.set(s.name, { type: null, isConst: true });
      break;
    }
    case 'TypeDef':
      scope.types.set(s.name, s.def);
      break;
    case 'Assign': {
      const targetType = typeOfTypeExpr(resolveVarType(s.target, scope));
      const exprType = inferType(s.value, scope);
      // undeclared check on the target
      checkLValueDeclared(s.target, scope, flags, diags);
      walkExpr(s.value, scope, flags, diags);
      if (targetType && exprType && targetType !== exprType) {
        if (isNarrowing(targetType, exprType)) {
          add(diags, flags, 'narrowing', {
            severity: 'warning',
            message: `Assigning ${exprType} to INTEGER variable may lose the fractional part`,
            range: s.value.range,
            code: 'narrowing',
          });
        } else if (!(targetType === 'real' && exprType === 'int') && !typesCompatible(targetType, exprType)) {
          add(diags, flags, 'typeMismatch', {
            severity: 'warning',
            message: `Assigning ${exprType} to a variable declared ${targetType}`,
            range: s.value.range,
            code: 'type-mismatch',
          });
        }
      }
      break;
    }
    case 'CallStmt': {
      const c = s.call;
      if (c.kind === 'CallExpr') {
        if (!scope.hasRoutine(c.callee) && !BUILTIN_PROCS.has(c.callee.toUpperCase())) {
          add(diags, flags, 'undeclared', {
            severity: 'error',
            message: `Procedure "${c.callee}" is not defined`,
            range: c.range,
            code: 'undeclared',
          });
        }
        for (const a of c.args) walkExpr(a, scope, flags, diags);
      } else if (c.kind === 'MethodCall') {
        walkExpr(c.obj, scope, flags, diags);
        for (const a of c.args) walkExpr(a, scope, flags, diags);
      }
      break;
    }
    case 'ExprStmt':
      walkExpr(s.expr, scope, flags, diags);
      break;
    case 'Output':
      for (const v of s.values) walkExpr(v, scope, flags, diags);
      break;
    case 'Input':
      checkLValueDeclared(s.target, scope, flags, diags);
      break;
    case 'If': {
      walkExpr(s.cond, scope, flags, diags);
      walkStatements(s.then, new Scope(scope), flags, diags);
      for (const ei of s.elseIfs) {
        walkExpr(ei.cond, scope, flags, diags);
        walkStatements(ei.body, new Scope(scope), flags, diags);
      }
      if (s.else) walkStatements(s.else, new Scope(scope), flags, diags);
      break;
    }
    case 'Case': {
      walkExpr(s.subject, scope, flags, diags);
      for (const b of s.branches) {
        for (const v of b.values) {
          walkExpr(v.lower, scope, flags, diags);
          if (v.upper) walkExpr(v.upper, scope, flags, diags);
        }
        walkStatements(b.body, new Scope(scope), flags, diags);
      }
      break;
    }
    case 'While':
      walkExpr(s.cond, scope, flags, diags);
      walkStatements(s.body, new Scope(scope), flags, diags);
      break;
    case 'Repeat':
      walkStatements(s.body, new Scope(scope), flags, diags);
      walkExpr(s.cond, scope, flags, diags);
      break;
    case 'For': {
      walkExpr(s.from, scope, flags, diags);
      walkExpr(s.to, scope, flags, diags);
      if (s.step) walkExpr(s.step, scope, flags, diags);
      const inner = new Scope(scope);
      inner.vars.set(s.loopVar.name, { type: null, isConst: false });
      walkStatements(s.body, inner, flags, diags);
      break;
    }
    case 'Return':
      if (s.value) walkExpr(s.value, scope, flags, diags);
      break;
    case 'ProcedureDef': {
      const inner = new Scope(scope);
      for (const p of s.params) inner.vars.set(p.name, { type: p.type, isConst: false });
      walkStatements(s.body, inner, flags, diags);
      break;
    }
    case 'FunctionDef': {
      const inner = new Scope(scope);
      for (const p of s.params) inner.vars.set(p.name, { type: p.type, isConst: false });
      walkStatements(s.body, inner, flags, diags);
      break;
    }
    case 'ClassDef': {
      const inner = new Scope(scope);
      for (const m of s.members) {
        if (m.kind === 'attr') {
          inner.vars.set(m.name, { type: m.type, isConst: false });
        } else {
          inner.routines.add(m.def.name);
        }
      }
      // method bodies see attributes as bare identifiers (guide style)
      for (const m of s.members) {
        if (m.kind === 'proc' || m.kind === 'func') {
          const mScope = new Scope(inner);
          const def = m.def;
          const params = def.params;
          for (const p of params) mScope.vars.set(p.name, { type: p.type, isConst: false });
          walkStatements(def.body, mScope, flags, diags);
        }
      }
      break;
    }
    case 'OpenFile':
      walkExpr(s.file, scope, flags, diags);
      break;
    case 'CloseFile':
      walkExpr(s.file, scope, flags, diags);
      break;
    case 'ReadFile':
      walkExpr(s.file, scope, flags, diags);
      checkLValueDeclared(s.target, scope, flags, diags);
      break;
    case 'WriteFile':
      walkExpr(s.file, scope, flags, diags);
      walkExpr(s.value, scope, flags, diags);
      break;
    case 'Seek':
      walkExpr(s.file, scope, flags, diags);
      walkExpr(s.address, scope, flags, diags);
      break;
    case 'GetRecord':
      walkExpr(s.file, scope, flags, diags);
      checkLValueDeclared(s.target, scope, flags, diags);
      break;
    case 'PutRecord':
      walkExpr(s.file, scope, flags, diags);
      walkExpr(s.value, scope, flags, diags);
      break;
    default:
      break;
  }
}

function checkLValueDeclared(target: Expr, scope: Scope, flags: StrictFlags, diags: Diagnostic[]): void {
  if (target.kind === 'Ident') {
    const known = scope.lookup(target.name) || scope.lookupEnumValue(target.name);
    if (!known && !isAttributeInClassScope(scope, target.name)) {
      add(diags, flags, 'undeclared', {
        severity: 'warning',
        message: `"${target.name}" is used without DECLARE`,
        hint: 'Add  DECLARE ' + target.name + ' : <TYPE>  before first use — exam answers are expected to declare variables.',
        range: target.range,
        code: 'undeclared',
      });
    }
    return;
  }
  if (target.kind === 'Index') walkExprForRead(target.base, scope, flags, diags);
  if (target.kind === 'Field') walkExprForRead(target.obj, scope, flags, diags);
  if (target.kind === 'Deref') walkExprForRead(target.ptr, scope, flags, diags);
}

/** Inside a class body scope, bare identifiers may be attributes. */
function isAttributeInClassScope(_scope: Scope, _name: string): boolean {
  // Scope chain marks class member scopes; approximation: treat as OK when
  // any enclosing scope was created for a ClassDef. We mark those via marker.
  return false;
}

function walkExprForRead(e: Expr, scope: Scope, flags: StrictFlags, diags: Diagnostic[]): void {
  walkExpr(e, scope, flags, diags);
}

function walkExpr(e: Expr, scope: Scope, flags: StrictFlags, diags: Diagnostic[]): void {
  switch (e.kind) {
    case 'Ident': {
      const known = scope.lookup(e.name) || scope.lookupEnumValue(e.name) ||
        PRIMITIVES.has(e.name);
      if (!known && !BUILTIN_PROCS.has(e.name.toUpperCase())) {
        add(diags, flags, 'undeclared', {
          severity: 'warning',
          message: `"${e.name}" is used without DECLARE`,
          hint: 'Declare it first:  DECLARE ' + e.name + ' : <TYPE>',
          range: e.range,
          code: 'undeclared',
        });
      }
      break;
    }
    case 'Index':
      walkExpr(e.base, scope, flags, diags);
      for (const i of e.indices) walkExpr(i, scope, flags, diags);
      break;
    case 'Field':
      walkExpr(e.obj, scope, flags, diags);
      break;
    case 'Deref':
      walkExpr(e.ptr, scope, flags, diags);
      break;
    case 'AddressOf':
      checkLValueDeclared(e.target, scope, flags, diags);
      break;
    case 'Unary':
      walkExpr(e.operand, scope, flags, diags);
      break;
    case 'Binary':
      walkExpr(e.left, scope, flags, diags);
      walkExpr(e.right, scope, flags, diags);
      break;
    case 'CallExpr': {
      if (!scope.hasRoutine(e.callee) && !BUILTIN_FUNCS.has(e.callee.toUpperCase())) {
        add(diags, flags, 'undeclared', {
          severity: 'error',
          message: `Function "${e.callee}" is not defined`,
          range: e.range,
          code: 'undeclared',
        });
      }
      for (const a of e.args) walkExpr(a, scope, flags, diags);
      break;
    }
    case 'MethodCall':
      walkExpr(e.obj, scope, flags, diags);
      for (const a of e.args) walkExpr(a, scope, flags, diags);
      break;
    case 'New':
      if (!scope.hasRoutine(e.className)) {
        add(diags, flags, 'undeclared', {
          severity: 'error',
          message: `Class "${e.className}" is not defined`,
          range: e.range,
          code: 'undeclared',
        });
      }
      for (const a of e.args) walkExpr(a, scope, flags, diags);
      break;
    default:
      break;
  }
}

// ---- light static type inference -----------------------------------------

type InferredType = 'int' | 'real' | 'string' | 'char' | 'bool' | 'date' | string | null;

function inferType(e: Expr, scope: Scope): InferredType {
  switch (e.kind) {
    case 'IntLit': return 'int';
    case 'RealLit': return 'real';
    case 'StringLit': return 'string';
    case 'CharLit': return 'char';
    case 'BoolLit': return 'bool';
    case 'DateLit': return 'date';
    case 'Ident': {
      const info = scope.lookup(e.name);
      if (info) return typeOfTypeExpr(info.type);
      const enumType = scope.lookupEnumValue(e.name);
      if (enumType) return enumType;
      return null;
    }
    case 'Index': return 'elem';
    case 'Field': return null;
    case 'Unary':
      if (e.op === '-') return inferType(e.operand, scope);
      return 'bool';
    case 'Binary': {
      if (e.op === 'AND' || e.op === 'OR') return 'bool';
      if (['=', '<>', '<', '>', '<=', '>='].includes(e.op)) return 'bool';
      if (e.op === '&') return 'string';
      if (e.op === '/') return 'real';
      if (e.op === 'DIV' || e.op === 'MOD') return 'int';
      const l = inferType(e.left, scope);
      const r = inferType(e.right, scope);
      if (l === 'real' || r === 'real') return 'real';
      if (l === 'int' && r === 'int') return 'int';
      return l ?? r ?? null;
    }
    case 'CallExpr': {
      if (e.callee === 'int') return 'int';
      if (e.callee === 'rand') return 'real';
      if (e.callee === 'length') return 'int';
      if (['left', 'right', 'mid', 'lcase', 'ucase'].includes(e.callee)) return 'string';
      if (e.callee === 'eof') return 'bool';
      return null;
    }
    default:
      return null;
  }
}

function resolveVarType(target: Expr, scope: Scope): TypeExpr | null {
  if (target.kind === 'Ident') {
    return scope.lookup(target.name)?.type ?? null;
  }
  if (target.kind === 'Index' && target.base.kind === 'Ident') {
    const t = scope.lookup(target.base.name)?.type;
    return t?.kind === 'ArrayType' ? t.elem : null;
  }
  return null;
}

function typeOfTypeExpr(t: TypeExpr | null): InferredType {
  if (!t) return null;
  switch (t.kind) {
    case 'TypeRef':
      if (PRIMITIVES.has(t.name)) {
        return t.name === 'integer' ? 'int'
          : t.name === 'real' ? 'real'
          : t.name === 'string' ? 'string'
          : t.name === 'char' ? 'char'
          : t.name === 'boolean' ? 'bool'
          : t.name === 'date' ? 'date'
          : t.name;
      }
      return t.name;
    case 'ArrayType': return 'elem';
    case 'SetType': return 'set';
    case 'PointerType': return 'ptr';
  }
}

function isNarrowing(target: InferredType, expr: InferredType): boolean {
  return target === 'int' && expr === 'real';
}

function typesCompatible(target: InferredType, expr: InferredType): boolean {
  if (!target || !expr) return true; // unknown — don't guess
  if (target === expr) return true;
  if (target === 'real' && expr === 'int') return true;
  if (target === 'string' && expr === 'char') return true;
  if (target === 'char' && expr === 'string') return true;
  return false;
}

function isLiteralExpr(e: Expr): boolean {
  switch (e.kind) {
    case 'IntLit':
    case 'RealLit':
    case 'StringLit':
    case 'CharLit':
    case 'BoolLit':
    case 'DateLit':
      return true;
    case 'Unary':
      return e.op === '-' && isLiteralExpr(e.operand);
    default:
      return false;
  }
}
