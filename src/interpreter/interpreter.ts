import {
  type Expr, type Stmt, type TypeDef, type ClassMember, type Visibility,
} from './ast';
import { Env, type ClassInfo, type FunctionInfo, type VariableInfo } from './env';
import { NGIBError, type Range } from './errors';
import { FileStore, serializeValue, deserializeValue } from './files';
import type { ExecEvent, FrameInfo } from './events';
import {
  EnumValue, NGIBObject, NGIBPointer, NGIBSet, displayValue, deepEquals, defaultValueFor,
  formatDate, isDate, isEnum, isInstance, isArray, isValidCalendarDate, parseDateLiteral, typeName,
  type Value,
} from './values';

export type { ExecEvent, FrameInfo } from './events';

class ReturnSignal {
  constructor(readonly value: Value) {}
}

/** Highest interpreter stack depth before we call it infinite recursion. */
const MAX_DEPTH = 512;

export class Interpreter {
  readonly globals = new Env();
  readonly files = new FileStore();

  /** Interpreter-managed routine stack (single-iterator execution). */
  private stack: FrameInfo[] = [];

  constructor() {
    this.stack.push({
      name: 'program',
      range: { start: { offset: 0, line: 1, col: 0 }, end: { offset: 0, line: 1, col: 0 } },
      env: this.globals,
      isGlobal: true,
    });
  }

  private snapshotStack(): FrameInfo[] {
    return this.stack.slice().reverse();
  }

  // ---- program execution -------------------------------------------------

  /** Execute top-level statements (registering definitions as encountered). */
  *execProgram(body: Stmt[]): Generator<ExecEvent, void, unknown> {
    yield* this.execBlock(body, this.globals);
  }

  private *execBlock(stmts: Stmt[], env: Env): Generator<ExecEvent, void, unknown> {
    for (const stmt of stmts) {
      yield* this.execStmt(stmt, env);
    }
  }

  private *execStmt(stmt: Stmt, env: Env): Generator<ExecEvent, void, unknown> {
    // Every statement announces itself: the debugger's stepping unit. The
    // innermost frame's range is kept current so paused snapshots show the
    // executing line of every frame.
    this.stack[this.stack.length - 1].range = stmt.range;
    yield { type: 'step', range: stmt.range, stack: this.snapshotStack(), env };

    switch (stmt.kind) {
      case 'Program':
        yield* this.execBlock(stmt.body, env);
        return;
      case 'Empty':
        return;
      case 'VarDecl': {
        const value = yield* defaultValueFor(stmt.type, stmt.range, this.typeResolver(env));
        for (const n of stmt.names) {
          env.declareVar({ name: n.name, display: n.display, value, kind: 'var', declaredType: stmt.type }, stmt.range);
        }
        return;
      }
      case 'ConstDecl': {
        let value: Value;
        if (stmt.value.kind === 'CallExpr' && stmt.value.callee === '__setliteral') {
          const elems: Value[] = [];
          for (const e of stmt.value.args) elems.push(yield* this.evalExpr(e, env));
          value = new NGIBSet(elems);
        } else {
          value = yield* this.evalExpr(stmt.value, env);
        }
        env.declareVar({ name: stmt.name, display: stmt.display, value, kind: 'const' }, stmt.range);
        return;
      }
      case 'TypeDef':
        env.types.set(stmt.name, { name: stmt.name, def: stmt.def });
        return;
      case 'Assign': {
        const value = yield* this.evalExpr(stmt.value, env);
        yield* this.assignTo(stmt.target, value, env);
        return;
      }
      case 'CallStmt': {
        const call = stmt.call;
        if (call.kind !== 'CallExpr' && call.kind !== 'MethodCall') {
          throw new NGIBError('runtime', 'internal', 'CALL needs a procedure or method call', stmt.range);
        }
        yield* this.evalCall(call, env);
        return;
      }
      case 'ExprStmt': {
        const value = yield* this.evalExpr(stmt.expr, env);
        yield { type: 'result', value, range: stmt.range };
        return;
      }
      case 'Output': {
        // The guide's examples put spacing inside the literals
        // ("You have ", Lives, " lives left"), so parts are joined directly.
        const parts: string[] = [];
        for (const v of stmt.values) {
          parts.push(displayValue(yield* this.evalExpr(v, env)));
        }
        yield { type: 'output', text: parts.join(''), range: stmt.range, stack: this.snapshotStack() };
        return;
      }
      case 'Input': {
        // The runner resumes the generator with the raw typed line.
        const raw = (yield { type: 'input', range: stmt.range, stack: this.snapshotStack() }) as string;
        const value = this.parseInputValue(raw);
        yield* this.assignTo(stmt.target, value, env);
        return;
      }
      case 'If': {
        if (this.truthy(yield* this.evalExpr(stmt.cond, env), stmt.cond.range)) {
          yield* this.execBlock(stmt.then, env);
        } else {
          for (const ei of stmt.elseIfs) {
            if (this.truthy(yield* this.evalExpr(ei.cond, env), ei.cond.range)) {
              yield* this.execBlock(ei.body, env);
              return;
            }
          }
          if (stmt.else) yield* this.execBlock(stmt.else, env);
        }
        return;
      }
      case 'Case': {
        const subject = yield* this.evalExpr(stmt.subject, env);
        for (const branch of stmt.branches) {
          if (branch.values.length === 0) continue; // OTHERWISE — tried last
          for (const val of branch.values) {
            const lower = yield* this.evalExpr(val.lower, env);
            let matched = false;
            if (val.upper) {
              const upper = yield* this.evalExpr(val.upper, env);
              matched = this.compareValues(subject, lower, '>=', val.lower.range) &&
                this.compareValues(subject, upper, '<=', val.upper.range);
            } else {
              matched = deepEquals(subject, lower);
            }
            if (matched) {
              yield* this.execBlock(branch.body, env);
              return;
            }
          }
        }
        const otherwise = stmt.branches.find((b) => b.values.length === 0);
        if (otherwise) yield* this.execBlock(otherwise.body, env);
        return;
      }
      case 'While': {
        while (this.truthy(yield* this.evalExpr(stmt.cond, env), stmt.cond.range)) {
          yield* this.execBlock(stmt.body, env);
        }
        return;
      }
      case 'Repeat': {
        do {
          yield* this.execBlock(stmt.body, env);
        } while (!this.truthy(yield* this.evalExpr(stmt.cond, env), stmt.cond.range));
        return;
      }
      case 'For': {
        const from = this.asInteger(yield* this.evalExpr(stmt.from, env), stmt.from.range, 'FOR start');
        const to = this.asInteger(yield* this.evalExpr(stmt.to, env), stmt.to.range, 'FOR end');
        const step = stmt.step
          ? this.asInteger(yield* this.evalExpr(stmt.step, env), stmt.step.range, 'STEP')
          : 1;
        if (step === 0) {
          throw new NGIBError('runtime', 'bad-value', 'STEP cannot be 0', stmt.step?.range ?? stmt.range);
        }
        env.declareVar(
          { name: stmt.loopVar.name, display: stmt.loopVar.display, value: from, kind: 'var' },
          stmt.range,
        );
        const positive = step > 0;
        for (
          let i = from;
          positive ? i <= to : i >= to;
          i += step
        ) {
          env.assignVar(stmt.loopVar.name, i, stmt.range);
          yield* this.execBlock(stmt.body, env);
        }
        // Loop variable retains the final (out-of-range) value, like most
        // exam mark schemes assume after a completed FOR.
        return;
      }
      case 'Return': {
        const value = stmt.value ? yield* this.evalExpr(stmt.value, env) : null;
        throw new ReturnSignal(value);
      }
      case 'ProcedureDef': {
        const info: FunctionInfo = {
          name: stmt.name,
          display: stmt.display,
          params: stmt.params,
          body: stmt.body,
          kind: 'procedure',
          visibility: 'default',
        };
        env.routines.set(stmt.name, info);
        return;
      }
      case 'FunctionDef': {
        const info: FunctionInfo = {
          name: stmt.name,
          display: stmt.display,
          params: stmt.params,
          returnType: stmt.ret,
          body: stmt.body,
          kind: 'function',
          visibility: 'default',
        };
        env.routines.set(stmt.name, info);
        return;
      }
      case 'ClassDef': {
        this.registerClass(stmt, env);
        return;
      }
      case 'OpenFile': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        this.files.openFile(name, stmt.mode, stmt.range);
        return;
      }
      case 'CloseFile': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        this.files.closeFile(name, stmt.range);
        return;
      }
      case 'ReadFile': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        const line = this.files.readFile(name, stmt.range);
        yield* this.assignTo(stmt.target, line, env);
        return;
      }
      case 'WriteFile': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        const value = yield* this.evalExpr(stmt.value, env);
        this.files.writeFile(name, displayValue(value), stmt.range);
        return;
      }
      case 'Seek': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        const addr = this.asInteger(yield* this.evalExpr(stmt.address, env), stmt.address.range, 'SEEK address');
        this.files.seek(name, addr, stmt.range);
        return;
      }
      case 'GetRecord': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        const raw = this.files.getRecord(name, stmt.range);
        const value: Value = raw === null ? null : deserializeValue(raw);
        yield* this.assignTo(stmt.target, value, env);
        return;
      }
      case 'PutRecord': {
        const name = this.asString(yield* this.evalExpr(stmt.file, env), stmt.file.range, 'file identifier');
        const value = yield* this.evalExpr(stmt.value, env);
        this.files.putRecord(name, serializeValue(value), stmt.range);
        return;
      }
    }
  }

  // ---- class machinery -----------------------------------------------------

  private registerClass(stmt: Extract<Stmt, { kind: 'ClassDef' }>, env: Env): void {
    const members = new Map<string, ClassMember>();
    const displayNames = new Map<string, string>();
    for (const m of stmt.members) {
      const name = m.kind === 'attr' ? m.name : m.def.name;
      members.set(name, m);
      displayNames.set(name, m.kind === 'attr' ? m.display : m.def.display);
    }
    env.classes.set(stmt.name, { name: stmt.name, superName: stmt.superName, members, displayNames });
  }

  private classChain(name: string, range: Range): ClassInfo[] {
    const chain: ClassInfo[] = [];
    let cls = this.globals.findClass(name);
    const seen = new Set<string>();
    while (cls) {
      if (seen.has(cls.name)) break;
      seen.add(cls.name);
      chain.push(cls);
      cls = cls.superName ? this.globals.findClass(cls.superName) : null;
    }
    if (chain.length === 0) {
      throw new NGIBError('runtime', 'unknown-identifier', `Unknown class "${name}"`, range);
    }
    return chain;
  }

  private findMethod(className: string, methodName: string, range: Range): FunctionInfo | null {
    for (const cls of this.classChain(className, range)) {
      const m = cls.members.get(methodName);
      if (m && (m.kind === 'proc' || m.kind === 'func')) {
        return {
          name: m.def.name,
          display: `${className}.${m.def.display}`,
          params: m.def.params,
          returnType: m.kind === 'func' ? m.def.ret : undefined,
          body: m.def.body,
          kind: m.kind === 'proc' ? 'procedure' : 'function',
          ownerClass: cls.name,
          visibility: m.vis,
        };
      }
    }
    return null;
  }

  private attrVisibility(clsName: string, attrName: string, range: Range): { vis: Visibility; cls: string } | null {
    for (const cls of this.classChain(clsName, range)) {
      const m = cls.members.get(attrName);
      if (m && m.kind === 'attr') return { vis: m.vis, cls: cls.name };
    }
    return null;
  }

  /** Instantiate: all attributes through the chain, defaults filled, then the
   *  nearest NEW runs with `this` bound. */
  private *instantiate(className: string, args: Expr[], env: Env, range: Range): Generator<ExecEvent, Value> {
    const chain = this.classChain(className, range);
    const attrs: Record<string, Value> = {};
    for (const cls of chain.slice().reverse()) {
      for (const m of cls.members.values()) {
        if (m.kind === 'attr') {
          attrs[m.name] = yield* defaultValueFor(m.type, m.range, this.typeResolver(env));
        }
      }
    }
    const obj: NGIBObject = { class: className, attrs };

    let ctor: FunctionInfo | null = null;
    for (const cls of chain) {
      const m = cls.members.get('new');
      if (m && (m.kind === 'proc')) {
        ctor = this.findMethod(className, 'new', range);
        break;
      }
    }
    if (ctor) {
      yield* this.callRoutine(ctor, obj, className, args, env, range);
    }
    return obj;
  }

  private typeResolver(env: Env): {
    lookupUserType(name: string): TypeDef | undefined;
    evalBound(e: Expr): Generator<ExecEvent, number>;
  } {
    return {
      lookupUserType: (n) => env.findType(n)?.def,
      evalBound: (e) => this.evalBoundExpr(e, env),
    };
  }

  private *evalBoundExpr(e: Expr, env: Env): Generator<ExecEvent, number> {
    const v = yield* this.evalExpr(e, env);
    return this.asInteger(v, e.range, 'array bound');
  }

  // ---- calls ----------------------------------------------------------------

  /** Entry for CALL Foo(...) / bare Sub(...) / method calls / function calls. */
  private *evalCall(
    callExpr: Expr & { kind: 'CallExpr' | 'MethodCall' },
    env: Env,
  ): Generator<ExecEvent, Value> {
    if (callExpr.kind === 'CallExpr') {
      // SUPER.NEW(...) arrives as MethodCall, so CallExpr is a plain routine call.
      const fn = env.findRoutine(callExpr.callee);
      if (!fn) {
        throw new NGIBError(
          'runtime',
          'unknown-identifier',
          `"${callExpr.callee}" is not a procedure or function`,
          callExpr.range,
        );
      }
      return yield* this.callRoutine(fn, null, null, callExpr.args, env, callExpr.range);
    }

    // MethodCall
    const objExpr = callExpr.obj;
    if (objExpr.kind === 'SuperRef') {
      const frame = this.currentMethodFrame();
      if (!frame || !frame.definingClass || !frame.thisObj) {
        throw new NGIBError('runtime', 'unknown-identifier', 'SUPER used outside a class method', callExpr.range);
      }
      const superName = this.classChain(frame.definingClass, callExpr.range)[0].superName;
      if (!superName) {
        throw new NGIBError('runtime', 'unknown-identifier', `${frame.definingClass} has no superclass`, callExpr.range);
      }
      const fn = this.findMethod(superName, callExpr.name, callExpr.range);
      if (!fn) {
        throw new NGIBError('runtime', 'unknown-identifier', `"${superName}" has no member "${callExpr.name}"`, callExpr.range);
      }
      return yield* this.callRoutine(fn, frame.thisObj, frame.definingClass, callExpr.args, env, callExpr.range);
    }

    const obj = yield* this.evalExpr(objExpr, env);
    if (!isInstance(obj)) {
      throw new NGIBError('runtime', 'bad-type', `${displayValue(obj)} is not an object`, objExpr.range);
    }
    const fn = this.findMethod(obj.class, callExpr.name, callExpr.range);
    if (!fn) {
      throw new NGIBError('runtime', 'unknown-identifier', `"${obj.class}" has no method "${callExpr.name}"`, callExpr.range);
    }
    this.checkAccess(fn.visibility, fn.ownerClass!, callExpr.name, callExpr.range);
    return yield* this.callRoutine(fn, obj, fn.ownerClass!, callExpr.args, env, callExpr.range);
  }

  /** The innermost frame, when it belongs to a method. Plain procedures do not
   *  inherit `this` from their caller. */
  private currentMethodFrame(): { definingClass: string | null; thisObj: NGIBObject | null } | null {
    const top = this.stack[this.stack.length - 1];
    if (!top) return null;
    if (top.env.definingClass !== null || top.env.thisObj !== null) {
      return { definingClass: top.env.definingClass, thisObj: top.env.thisObj };
    }
    return null;
  }

  private checkAccess(vis: Visibility, ownerClass: string, memberName: string, range: Range): void {
    if (vis !== 'private') return;
    const ctx = this.currentMethodFrame();
    const inClass = ctx?.definingClass !== null && ctx?.definingClass !== undefined &&
      this.classChain(ctx.definingClass, range).some((c) => c.name === ownerClass);
    if (!inClass) {
      throw new NGIBError('runtime', 'unknown-identifier', `"${memberName}" is PRIVATE to ${ownerClass}`, range);
    }
  }

  *callRoutine(
    fn: FunctionInfo,
    thisObj: NGIBObject | null,
    definingClass: string | null,
    args: Expr[],
    callerEnv: Env,
    callRange: Range,
  ): Generator<ExecEvent, Value> {
    if (this.stack.length >= MAX_DEPTH) {
      throw new NGIBError('runtime', 'stack-overflow', 'Stack overflow — recursion too deep (possibly infinite)', callRange);
    }
    if (args.length !== fn.params.length) {
      throw new NGIBError(
        'runtime',
        'bad-arity',
        `${fn.display} expects ${fn.params.length} ${fn.params.length === 1 ? 'parameter' : 'parameters'}, got ${args.length}`,
        callRange,
      );
    }

    const frame = new Env(this.globals);
    frame.thisObj = thisObj;
    frame.definingClass = definingClass;

    for (let i = 0; i < fn.params.length; i++) {
      const p = fn.params[i];
      const info: VariableInfo = {
        name: p.name,
        display: p.display,
        value: null,
        kind: 'var',
        declaredType: p.type,
      };
      if (p.mode === 'ref') {
        info.alias = yield* this.resolveCell(args[i], callerEnv);
      } else {
        // by value: deep copy so mutation inside cannot leak out
        const v = yield* this.evalExpr(args[i], callerEnv);
        info.value = this.deepCopy(v);
      }
      frame.declareVar(info, p.range);
    }

    this.stack.push({ name: fn.display, range: callRange, env: frame, isGlobal: false });
    yield { type: 'call', name: fn.display, stack: this.snapshotStack() };
    let result: Value = null;
    try {
      yield* this.execBlock(fn.body, frame);
      if (fn.kind === 'function') {
        throw new NGIBError('runtime', 'no-return-value', `Function ${fn.display} finished without RETURN`, callRange);
      }
    } catch (e) {
      if (e instanceof ReturnSignal) {
        if (fn.kind === 'procedure' && e.value !== null) {
          throw new NGIBError('runtime', 'bad-value', `Procedures cannot RETURN a value (${fn.display})`, callRange);
        }
        result = e.value;
      } else {
        throw e;
      }
    } finally {
      this.stack.pop();
    }
    yield { type: 'return', name: fn.display, value: result, stack: this.snapshotStack() };
    return result;
  }

  // ---- expressions ----------------------------------------------------------

  *evalExpr(e: Expr, env: Env): Generator<ExecEvent, Value> {
    switch (e.kind) {
      case 'IntLit': return e.value;
      case 'RealLit': return e.value;
      case 'StringLit': return e.value;
      case 'CharLit': return e.value;
      case 'BoolLit': return e.value;
      case 'DateLit': {
        const d = parseDateLiteral(e.text);
        if (!isValidCalendarDate(d)) {
          throw new NGIBError('runtime', 'bad-value', `${e.text} is not a valid calendar date`, e.range);
        }
        return d;
      }
      case 'Ident':
        return this.resolveIdent(e.name, e.range, env);
      case 'Index':
        return (yield* this.resolveCell(e, env)).get();
      case 'Field':
        return (yield* this.resolveCell(e, env)).get();
      case 'Deref': {
        const ptr = yield* this.evalExpr(e.ptr, env);
        if (ptr === null) {
          throw new NGIBError('runtime', 'bad-value', 'Dereferencing a null pointer — nothing has been assigned to it', e.range);
        }
        if (!(ptr instanceof NGIBPointer)) {
          throw new NGIBError('runtime', 'bad-type', `${displayValue(ptr)} is not a pointer`, e.range);
        }
        return ptr.get();
      }
      case 'AddressOf': {
        return yield* this.resolveCell(e.target, env);
      }
      case 'Unary': {
        const v = yield* this.evalExpr(e.operand, env);
        if (e.op === '-') {
          return -this.asNumber(v, e.operand.range, 'unary minus');
        }
        return !this.truthy(v, e.range);
      }
      case 'Binary':
        return yield* this.evalBinary(e.op, e.left, e.right, env);
      case 'CallExpr': {
        const v = yield* this.evalCallExprFunction(e, env);
        return v;
      }
      case 'MethodCall':
        return yield* this.evalCall(e, env);
      case 'New':
        return yield* this.instantiate(e.className, e.args, env, e.range);
      case 'SuperNew': // unreachable — parser makes SUPER.NEW a MethodCall
        return null;
      case 'SuperRef': {
        const frame = this.currentMethodFrame();
        if (!frame || !frame.thisObj) {
          throw new NGIBError('runtime', 'unknown-identifier', 'SUPER used outside a class method', e.range);
        }
        // super attr access is unusual; treat like this.attr
        const visInfo = this.attrVisibility(frame.thisObj.class, e.name, e.range);
        if (!visInfo) {
          throw new NGIBError('runtime', 'unknown-identifier', `"${frame.thisObj.class}" has no attribute "${e.name}"`, e.range);
        }
        return frame.thisObj.attrs[e.name];
      }
    }
  }

  private *evalCallExprFunction(e: Expr & { kind: 'CallExpr' }, env: Env): Generator<ExecEvent, Value> {
    // builtin functions first
    const builtin = this.lookupBuiltin(e.callee);
    if (builtin) {
      const args: Value[] = [];
      for (const a of e.args) args.push(yield* this.evalExpr(a, env));
      return yield* builtin(args, e.range, this);
    }
    const fn = env.findRoutine(e.callee);
    if (fn) {
      if (fn.kind === 'procedure') {
        throw new NGIBError('runtime', 'bad-value', `${fn.display} is a PROCEDURE — call it with CALL ${fn.display}(...)`, e.range);
      }
      return yield* this.callRoutine(fn, null, null, e.args, env, e.range);
    }
    // Inside a method, a bare name may be a method of `this`.
    const frame = this.currentMethodFrame();
    if (frame?.thisObj) {
      const method = this.findMethod(frame.thisObj.class, e.callee, e.range);
      if (method) {
        const owner = method.ownerClass ?? null;
        this.checkAccess(method.visibility, owner!, e.callee, e.range);
        return yield* this.callRoutine(method, frame.thisObj, owner, e.args, env, e.range);
      }
    }
    throw new NGIBError('runtime', 'unknown-identifier', `"${e.callee}" is not a function`, e.range);
  }

  private *evalBinary(op: string, leftE: Expr, rightE: Expr, env: Env): Generator<ExecEvent, Value> {
    // short-circuit logic
    if (op === 'AND') {
      const l = this.truthy(yield* this.evalExpr(leftE, env), leftE.range);
      if (!l) return false;
      return this.truthy(yield* this.evalExpr(rightE, env), rightE.range);
    }
    if (op === 'OR') {
      const l = this.truthy(yield* this.evalExpr(leftE, env), leftE.range);
      if (l) return true;
      return this.truthy(yield* this.evalExpr(rightE, env), rightE.range);
    }

    const l = yield* this.evalExpr(leftE, env);
    const r = yield* this.evalExpr(rightE, env);

    switch (op) {
      case '+':
      case '-':
      case '*': {
        if (op === '+' && (typeof l === 'string' || typeof r === 'string')) {
          throw new NGIBError('runtime', 'bad-type', 'Use & to join strings, not +', leftE.range);
        }
        const a = this.asNumber(l, leftE.range, `'${op}'`);
        const b = this.asNumber(r, rightE.range, `'${op}'`);
        if (op === '+') return a + b;
        if (op === '-') return a - b;
        return a * b;
      }
      case '/': {
        const a = this.asNumber(l, leftE.range, "'/'");
        const b = this.asNumber(r, rightE.range, "'/'");
        if (b === 0) throw new NGIBError('runtime', 'division-by-zero', 'Division by zero', rightE.range);
        return a / b; // always REAL per the guide
      }
      case 'DIV': {
        const a = this.asInteger2(l, leftE.range, 'DIV');
        const b = this.asInteger2(r, rightE.range, 'DIV');
        if (b === 0) throw new NGIBError('runtime', 'division-by-zero', 'Division by zero', rightE.range);
        return Math.trunc(a / b);
      }
      case 'MOD': {
        const a = this.asInteger2(l, leftE.range, 'MOD');
        const b = this.asInteger2(r, rightE.range, 'MOD');
        if (b === 0) throw new NGIBError('runtime', 'division-by-zero', 'Division by zero', rightE.range);
        return a - Math.trunc(a / b) * b; // remainder follows the dividend
      }
      case '&': {
        return this.asString(l, leftE.range, '&') + this.asString(r, rightE.range, '&');
      }
      case '=':
        return deepEquals(l, r);
      case '<>':
        return !deepEquals(l, r);
      case '<':
      case '>':
      case '<=':
      case '>=':
        return this.compareValues(l, r, op as '<' | '>' | '<=' | '>=', leftE.range);
      default:
        throw new NGIBError('runtime', 'internal', `Unknown operator ${op}`, leftE.range);
    }
  }

  private compareValues(l: Value, r: Value, op: string, range: Range): boolean {
    const cmp = this.compare(l, r, range);
    switch (op) {
      case '<': return cmp < 0;
      case '>': return cmp > 0;
      case '<=': return cmp <= 0;
      case '>=': return cmp >= 0;
      default: throw new NGIBError('runtime', 'internal', 'unreachable compare', range);
    }
  }

  private compare(l: Value, r: Value, range: Range): number {
    if (typeof l === 'number' && typeof r === 'number') return l < r ? -1 : l > r ? 1 : 0;
    if (typeof l === 'string' && typeof r === 'string') return l < r ? -1 : l > r ? 1 : 0;
    if (typeof l === 'boolean' && typeof r === 'boolean') return (l === r ? 0 : l ? 1 : -1);
    if (isDate(l) && isDate(r)) {
      const a = l.year * 10000 + l.month * 100 + l.day;
      const b = r.year * 10000 + r.month * 100 + r.day;
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (isEnum(l) && isEnum(r) && l.type === r.type) return l.index < r.index ? -1 : l.index > r.index ? 1 : 0;
    throw new NGIBError(
      'runtime',
      'bad-type',
      `Cannot compare ${typeName(l)} with ${typeName(r)}`,
      range,
    );
  }

  // ---- identifiers, cells, assignment -----------------------------------------

  private resolveIdent(name: string, range: Range, env: Env): Value {
    // 1. variables (frame chain → globals)
    const varEnv = env.findVarEnv(name);
    if (varEnv) {
      const info = varEnv.vars.get(name)!;
      return info.alias ? info.alias.get() : info.value;
    }
    // 2. attributes of the enclosing method's `this`
    const frame = this.currentMethodFrame();
    if (frame?.thisObj && name in frame.thisObj.attrs) {
      const visInfo = this.attrVisibility(frame.thisObj.class, name, range);
      if (visInfo) this.checkAccess(visInfo.vis, visInfo.cls, name, range);
      return frame.thisObj.attrs[name];
    }
    // 3. enumeration values
    for (const [, t] of [...envTypesInScope(env)]) {
      if (t.def.kind === 'Enum' && t.def.values.includes(name)) {
        return new EnumValue(t.name, t.def.values.indexOf(name), name);
      }
    }
    throw new NGIBError('runtime', 'unknown-identifier', `"${name}" has not been assigned a value`, range);
  }

  /** Resolve an lvalue into a get/set cell. */
  /** Resolve an lvalue into a get/set cell. `create` allows dynamic
   *  declaration on first assignment (current frame). */
  *resolveCell(target: Expr, env: Env, create = false): Generator<ExecEvent, NGIBPointer> {
    switch (target.kind) {
      case 'Ident': {
        let holder = env.findVarEnv(target.name);
        // Before dynamically creating a local, prefer a matching attribute of
        // `this` (bare identifiers in methods resolve to attributes).
        if (!holder && create) {
          const mf = this.currentMethodFrame();
          if (mf?.thisObj && target.name in mf.thisObj.attrs) {
            const visInfo = this.attrVisibility(mf.thisObj.class, target.name, target.range);
            if (visInfo) this.checkAccess(visInfo.vis, visInfo.cls, target.name, target.range);
            const attrs = mf.thisObj.attrs;
            return new NGIBPointer(() => attrs[target.name], (v) => { attrs[target.name] = v; });
          }
          env.declareVar({ name: target.name, display: target.name, value: null, kind: 'var' }, target.range);
          holder = env;
        }
        if (holder) {
          const info = holder.vars.get(target.name)!;
          if (info.alias) return info.alias; // BYREF param itself
          return new NGIBPointer(
            () => info.value,
            (v) => {
              if (info.kind === 'const') {
                throw new NGIBError('runtime', 'const-assign', `"${info.display}" is a CONSTANT and cannot be reassigned`, target.range);
              }
              info.value = v;
            },
          );
        }
        // attribute of `this`
        const frame = this.currentMethodFrame();
        if (frame?.thisObj && target.name in frame.thisObj.attrs) {
          const visInfo = this.attrVisibility(frame.thisObj.class, target.name, target.range);
          if (visInfo) this.checkAccess(visInfo.vis, visInfo.cls, target.name, target.range);
          const attrs = frame.thisObj.attrs;
          return new NGIBPointer(() => attrs[target.name], (v) => { attrs[target.name] = v; });
        }
        throw new NGIBError('runtime', 'unknown-identifier', `"${target.name}" has not been declared`, target.range);
      }
      case 'Index': {
        const arr = yield* this.evalExpr(target.base, env);
        if (!arr || typeof arr !== 'object' || !('dims' in arr)) {
          throw new NGIBError('runtime', 'bad-type', `${displayValue(arr)} is not an array`, target.base.range);
        }
        const a = arr as import('./values').NGIBArray;
        if (target.indices.length !== a.dims.length) {
          throw new NGIBError(
            'runtime',
            'bad-index',
            `Array needs ${a.dims.length} subscript${a.dims.length === 1 ? '' : 's'}, got ${target.indices.length}`,
            target.range,
          );
        }
        let idx = 0;
        for (let d = 0; d < a.dims.length; d++) {
          const raw = yield* this.evalExpr(target.indices[d], env);
          const i = this.asInteger(raw, target.indices[d].range, 'subscript');
          const { lower, upper } = a.dims[d];
          if (i < lower || i > upper) {
            throw new NGIBError(
              'runtime',
              'out-of-bounds',
              `Subscript ${i} out of range ${lower}:${upper}`,
              target.indices[d].range,
            );
          }
          idx = idx * (upper - lower + 1) + (i - lower);
        }
        const elems = a.elems;
        const at = idx;
        return new NGIBPointer(() => elems[at], (v) => { elems[at] = v; });
      }
      case 'Field': {
        const obj = yield* this.evalExpr(target.obj, env);
        if (!isInstance(obj)) {
          if (obj && typeof obj === 'object' && !isEnum(obj) && !isDate(obj) && target.name in obj) {
            const rec = obj as Record<string, Value>;
            return new NGIBPointer(() => rec[target.name], (v) => { rec[target.name] = v; });
          }
          throw new NGIBError('runtime', 'bad-type', `${displayValue(obj)} has no fields`, target.obj.range);
        }
        const visInfo = this.attrVisibility(obj.class, target.name, target.range);
        if (!visInfo) {
          throw new NGIBError('runtime', 'unknown-identifier', `"${obj.class}" has no attribute "${target.name}"`, target.range);
        }
        this.checkAccess(visInfo.vis, visInfo.cls, target.name, target.range);
        const attrs = obj.attrs;
        return new NGIBPointer(() => attrs[target.name], (v) => { attrs[target.name] = v; });
      }
      case 'Deref': {
        const ptr = yield* this.evalExpr(target.ptr, env);
        if (!(ptr instanceof NGIBPointer)) {
          throw new NGIBError('runtime', 'bad-type', `${displayValue(ptr)} is not a pointer`, target.ptr.range);
        }
        return ptr;
      }
      default:
        throw new NGIBError('runtime', 'not-lvalue', 'This expression cannot be assigned to', target.range);
    }
  }

  *assignTo(target: Expr, value: Value, env: Env): Generator<ExecEvent, void> {
    // Whole-array assignment and record copy: deep copy on store.
    const cell = yield* this.resolveCell(target, env, true);
    cell.set(this.deepCopy(value));
  }

  // ---- input parsing -------------------------------------------------------------

  parseInputValue(raw: string): Value {
    const s = raw.trim();
    if (s === '') return '';
    if (/^[+-]?\d+$/.test(s)) return parseInt(s, 10);
    if (/^[+-]?\d*\.\d+$/.test(s)) return parseFloat(s);
    if (/^TRUE$/i.test(s)) return true;
    if (/^FALSE$/i.test(s)) return false;
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
      const d = parseDateLiteral(s);
      if (isValidCalendarDate(d)) return d;
    }
    if (s.length === 2 && (s[0] === "'" || s[0] === '\uA78C') && (s[1] === "'" || s[1] === '\uA78C')) return '';
    if (
      (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
      ((s.startsWith("'") || s.startsWith('\uA78C')) && (s.endsWith("'") || s.endsWith('\uA78C')) && s.length >= 2)
    ) {
      return s.slice(1, -1);
    }
    return s;
  }

  /** Feed a typed input line into the currently-pending INPUT. */
  consumeInput(raw: string): Value {
    return this.parseInputValue(raw);
  }

  // ---- type coercion helpers ---------------------------------------------------

  private truthy(v: Value, range: Range): boolean {
    if (typeof v === 'boolean') return v;
    throw new NGIBError('runtime', 'bad-type', `Expected BOOLEAN, got ${typeName(v)}`, range);
  }

  private asNumber(v: Value, range: Range, what: string): number {
    if (typeof v === 'number') return v;
    throw new NGIBError('runtime', 'bad-type', `${what} needs a number, got ${typeName(v)}`, range);
  }

  private asInteger(v: Value, range: Range, what: string): number {
    if (typeof v === 'number' && Number.isInteger(v)) return v;
    if (typeof v === 'number') return Math.trunc(v);
    throw new NGIBError('runtime', 'bad-type', `${what} must be an INTEGER, got ${typeName(v)}`, range);
  }

  private asInteger2(v: Value, range: Range, what: string): number {
    if (typeof v === 'number' && Number.isInteger(v)) return v;
    throw new NGIBError('runtime', 'bad-type', `${what} needs INTEGER operands, got ${typeName(v)}`, range);
  }

  private asString(v: Value, range: Range, what: string): string {
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return displayValue(v);
    if (isDate(v)) return formatDate(v);
    if (isEnum(v)) return v.name.toUpperCase();
    throw new NGIBError('runtime', 'bad-type', `${what} needs text, got ${typeName(v)}`, range);
  }

  deepCopy(v: Value): Value {
    if (v === null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    if (isDate(v)) return { ...v };
    if (isEnum(v)) return new EnumValue(v.type, v.index, v.name);
    if (v instanceof NGIBSet) return new NGIBSet(v.members.map((m) => this.deepCopy(m)));
    if (v instanceof NGIBPointer) return v; // pointers copy by reference
    if (isArray(v)) {
      return { dims: v.dims.map((d) => ({ ...d })), elems: v.elems.map((e) => this.deepCopy(e)) };
    }
    if (isInstance(v)) {
      const attrs: Record<string, Value> = {};
      for (const [k, val] of Object.entries(v.attrs)) attrs[k] = this.deepCopy(val);
      return { class: v.class, attrs };
    }
    // record
    const out: Record<string, Value> = {};
    for (const [k, val] of Object.entries(v as Record<string, Value>)) out[k] = this.deepCopy(val);
    return out;
  }

  // ---- builtins -----------------------------------------------------------------

  private builtinTable: Record<string, (args: Value[], range: Range, interp: Interpreter) => Generator<ExecEvent, Value>> = {
    left: (args, range) => {
      this.expectArity(args, 2, 'LEFT', range);
      const s = this.asString(args[0], range, 'LEFT');
      const n = this.asInteger(args[1], range, 'LEFT');
      return genValue(s.slice(0, Math.max(0, n)));
    },
    right: (args, range) => {
      this.expectArity(args, 2, 'RIGHT', range);
      const s = this.asString(args[0], range, 'RIGHT');
      const n = this.asInteger(args[1], range, 'RIGHT');
      return genValue(n <= 0 ? '' : s.slice(-n));
    },
    mid: (args, range) => {
      this.expectArity(args, 3, 'MID', range);
      const s = this.asString(args[0], range, 'MID');
      const x = this.asInteger(args[1], range, 'MID');
      const y = this.asInteger(args[2], range, 'MID');
      if (x < 1) throw new NGIBError('runtime', 'out-of-bounds', `MID position starts at 1, got ${x}`, range);
      return genValue(s.slice(x - 1, x - 1 + Math.max(0, y)));
    },
    length: (args, range) => {
      this.expectArity(args, 1, 'LENGTH', range);
      const s = this.asString(args[0], range, 'LENGTH');
      return genValue(s.length);
    },
    lcase: (args, range) => {
      this.expectArity(args, 1, 'LCASE', range);
      const s = this.asString(args[0], range, 'LCASE');
      return genValue(s.toLowerCase());
    },
    ucase: (args, range) => {
      this.expectArity(args, 1, 'UCASE', range);
      const s = this.asString(args[0], range, 'UCASE');
      return genValue(s.toUpperCase());
    },
    int: (args, range) => {
      this.expectArity(args, 1, 'INT', range);
      const v = this.asNumber(args[0], range, 'INT');
      return genValue(Math.trunc(v));
    },
    rand: (args, range) => {
      this.expectArity(args, 1, 'RAND', range);
      const x = this.asInteger(args[0], range, 'RAND');
      return genValue(Math.random() * x);
    },
    eof: (args, range, interp) => {
      this.expectArity(args, 1, 'EOF', range);
      const name = this.asString(args[0], range, 'EOF');
      return genValue(interp.files.eof(name, range));
    },
    __setliteral: (args) => genValue(new NGIBSet(args)),
  };

  private lookupBuiltin(name: string) {
    return this.builtinTable[name] ?? null;
  }

  private expectArity(args: Value[], n: number, name: string, range: Range): void {
    if (args.length !== n) {
      throw new NGIBError('runtime', 'bad-arity', `${name} expects ${n} argument${n === 1 ? '' : 's'}, got ${args.length}`, range);
    }
  }

  /** Procedures callable with CALL (builtins without return values). */
  builtinProcedureNames(): string[] {
    return ['BEEP'];
  }
}

function genValue(v: Value): Generator<ExecEvent, Value> {
  return (function* () {
    return v;
  })();
}

function* envTypesInScope(env: Env): Generator<[string, { name: string; def: import('./ast').TypeDef }]> {
  let e: Env | null = env;
  while (e) {
    for (const [k, v] of e.types) yield [k, v] as [string, { name: string; def: import('./ast').TypeDef }];
    e = e.parent;
  }
}

