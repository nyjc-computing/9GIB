import {
  type BinaryOp, type CaseBranch, type ClassMember, type Expr, type Param, type ParamMode,
  type Stmt, type TypeExpr, type Visibility,
} from './ast';
import { NGIBError, type Range } from './errors';
import { tokenize } from './lexer';
import { Tok, type Token } from './tokens';

const can = (s: string): string => s.toLowerCase();

class Parser {
  private ts: Token[];
  private pos = 0;

  constructor(src: string) {
    this.ts = tokenize(src);
  }

  // ---- token helpers -------------------------------------------------

  private peek(off = 0): Token {
    return this.ts[Math.min(this.pos + off, this.ts.length - 1)];
  }

  private next(): Token {
    return this.ts[this.pos++];
  }

  private at(type: Tok, off = 0): boolean {
    return this.peek(off).type === type;
  }

  private atAny(...types: Tok[]): boolean {
    return types.includes(this.peek().type);
  }

  private expect(type: Tok, what: string): Token {
    const t = this.peek();
    if (t.type !== type) {
      throw this.err(
        'syntax',
        `Expected ${what} but found ${describeToken(t)}`,
        t.range,
        this.hintFor(type),
      );
    }
    return this.next();
  }

  /** Identifiers, or NEW for constructors. Canonical text is lower-cased. */
  private expectMemberName(what: string): Token {
    const t = this.peek();
    if (t.type === Tok.Ident || t.type === Tok.KwNew) {
      return this.next();
    }
    throw this.err('syntax', `Expected ${what} but found ${describeToken(t)}`, t.range);
  }

  private hintFor(type: Tok): string | undefined {
    switch (type) {
      case Tok.Assign:
        return 'an assignment looks like  name ← value  (ASCII "<-" is also accepted)';
      case Tok.Colon:
        return 'declarations look like  DECLARE Count : INTEGER';
      case Tok.KwThen:
        return 'an IF is written  IF condition THEN';
      default:
        return undefined;
    }
  }

  /** A parse error with an optional teaching hint. The hint rides on the
   *  NGIBError `message` after a blank line; the UI renders it as a second line. */
  private err(code: 'syntax' | 'incomplete', message: string, range: Range, hint?: string): NGIBError {
    return new NGIBError('parse', code, hint ? `${message}\n${hint}` : message, range);
  }

  private incomplete(expected: string, opener: Token | null): NGIBError {
    const t = this.peek();
    const openerNote = opener ? ` to close ${describeToken(opener)} on line ${opener.range.start.line}` : '';
    return this.err(
      'incomplete',
      `${t.type === Tok.Eof ? 'Unexpected end of input' : `Unexpected ${describeToken(t)}`} — expected ${expected}${openerNote}`,
      t.range,
    );
  }

  /** Token range from `from` up to (not including) the current token. */
  private rangeFrom(from: Token): Range {
    const prev = this.ts[Math.max(0, this.pos - 1)];
    return { start: from.range.start, end: prev.range.end };
  }

  // ---- entry points ---------------------------------------------------

  parseProgram(): Stmt {
    const first = this.peek();
    const body = this.parseStatementList(Tok.Eof, null);
    return { kind: 'Program', body, range: { start: first.range.start, end: this.rangeFrom(first).end } };
  }

  /** Statements until `terminator` (or EOF when terminator is Eof). The
   *  terminator token is left unconsumed. `extraStop` lets CASE bodies stop at
   *  the next branch's value list. */
  private parseStatementList(terminator: Tok, opener: Token | null, extraStop?: (t: Token) => boolean): Stmt[] {
    const body: Stmt[] = [];
    for (;;) {
      if (this.statementTerminates(terminator) || (extraStop !== undefined && extraStop(this.peek()))) {
        return body;
      }
      if (this.at(Tok.Eof)) {
        if (terminator === Tok.Eof) return body;
        throw this.incomplete(endKeywordName(terminator), opener);
      }
      body.push(...this.parseStatement());
    }
  }

  private statementTerminates(terminator: Tok): boolean {
    switch (terminator) {
      case Tok.Eof:
        return false;
      case Tok.KwElse: // IF bodies end at ELSE, ELSE IF or ENDIF
        return this.at(Tok.KwElse) || this.at(Tok.KwEndIf) || this.atElseIf();
      case Tok.KwEndIf:
        return this.at(Tok.KwEndIf) || this.at(Tok.KwElse) || this.atElseIf();
      case Tok.KwEndCase:
        return this.at(Tok.KwEndCase) || this.at(Tok.KwOtherwise);
      default:
        return this.at(terminator);
    }
  }

  private atElseIf(): boolean {
    return this.at(Tok.KwElse) && this.peek(1).type === Tok.KwIf;
  }

  // ---- statements -------------------------------------------------------

  /** Returns one or more statements (a stray value branch of a CASE etc. may
   *  yield several through recursion). */
  private parseStatement(): Stmt[] {
    const t = this.peek();
    switch (t.type) {
      case Tok.KwDeclare:
        return [this.parseDeclare()];
      case Tok.KwConstant:
        return [this.parseConstant()];
      case Tok.KwType:
        return [this.parseTypeDef()];
      case Tok.KwDefine:
        return [this.parseDefine()];
      case Tok.KwClass:
        return [this.parseClass()];
      case Tok.KwProcedure:
        return [this.parseProcedure()];
      case Tok.KwFunction:
        return [this.parseFunction()];
      case Tok.KwIf:
        return [this.parseIf()];
      case Tok.KwCase:
        return [this.parseCase()];
      case Tok.KwWhile:
        return [this.parseWhile()];
      case Tok.KwRepeat:
        return [this.parseRepeat()];
      case Tok.KwFor:
        return [this.parseFor()];
      case Tok.KwInput:
        return [this.parseInput()];
      case Tok.KwOutput:
      case Tok.KwPrint:
        return [this.parseOutput()];
      case Tok.KwCall:
        return [this.parseCallStmt()];
      case Tok.KwReturn:
        return [this.parseReturn()];
      case Tok.KwOpenFile:
        return [this.parseOpenFile()];
      case Tok.KwCloseFile:
        return [this.parseCloseFile()];
      case Tok.KwReadFile:
        return [this.parseReadFile()];
      case Tok.KwWriteFile:
        return [this.parseWriteFile()];
      case Tok.KwSeek:
        return [this.parseSeek()];
      case Tok.KwGetRecord:
        return [this.parseGetRecord()];
      case Tok.KwPutRecord:
        return [this.parsePutRecord()];
      case Tok.KwNext:
      case Tok.KwElse:
      case Tok.KwEndIf:
      case Tok.KwEndCase:
      case Tok.KwEndWhile:
      case Tok.KwUntil:
      case Tok.KwEndProcedure:
      case Tok.KwEndFunction:
      case Tok.KwEndType:
      case Tok.KwEndClass:
      case Tok.KwOtherwise:
        throw this.err('syntax', `Unexpected ${describeToken(t)} — this ends a block that was not opened`, t.range);
      default:
        return this.parseSimpleStatement();
    }
  }

  /** Assignment, bare procedure call, or a bare expression (REPL). */
  private parseSimpleStatement(): Stmt[] {
    const start = this.peek();
    const expr = this.parseExpr();

    if (this.at(Tok.Assign)) {
      const assignTok = this.next();
      if (!isLValue(expr)) {
        throw this.err(
          'syntax',
          'The left-hand side of ← must be a variable, array element, record field or pointer dereference',
          assignTok.range,
        );
      }
      const value = this.parseExpr();
      this.endOfStatement();
      return [{ kind: 'Assign', target: expr, value, range: this.rangeFrom(start) }];
    }

    if (expr.kind === 'CallExpr') {
      this.endOfStatement();
      return [{ kind: 'CallStmt', call: expr, range: this.rangeFrom(start) }];
    }
    if (expr.kind === 'MethodCall') {
      this.endOfStatement();
      return [{ kind: 'CallStmt', call: expr, range: this.rangeFrom(start) }];
    }

    // A bare expression — only sensible in the REPL; harmless anywhere.
    this.endOfStatement();
    return [{ kind: 'ExprStmt', expr, range: this.rangeFrom(start) }];
  }

  /** Statements end at end-of-line or EOF. The token stream carries no newline
   *  tokens, so "end of statement" is: EOF, a block keyword (one-line constructs),
   *  or the start of the next statement. */
  private endOfStatement(): void {
    const t = this.peek();
    if (t.type === Tok.Eof) return;
    if (isBlockKeyword(t.type) || this.atElseIf()) return;
    if (startsStatement(t.type)) return;
    if (this.atCaseValueBoundary()) return; // next CASE branch's values
    throw this.err('syntax', `Unexpected ${describeToken(t)} after statement`, t.range);
  }

  private parseDeclare(): Stmt {
    const start = this.expect(Tok.KwDeclare, 'DECLARE');
    const names: Array<{ name: string; display: string }> = [];
    for (;;) {
      const idTok = this.expect(Tok.Ident, 'an identifier');
      names.push({ name: can(idTok.text), display: idTok.text });
      if (this.at(Tok.Comma)) {
        this.next();
        continue;
      }
      break;
    }
    this.expect(Tok.Colon, "':'");
    const type = this.parseTypeExpr();
    const stmt: Stmt = { kind: 'VarDecl', names, type, range: this.rangeFrom(start) };
    this.endOfStatement();
    return stmt;
  }

  private parseConstant(): Stmt {
    const start = this.expect(Tok.KwConstant, 'CONSTANT');
    const idTok = this.expect(Tok.Ident, 'an identifier');
    this.expect(Tok.Eq, "'='");
    const value = this.parseExpr();
    this.endOfStatement();
    return { kind: 'ConstDecl', name: can(idTok.text), display: idTok.text, value, range: this.rangeFrom(start) };
  }

  private parseTypeDef(): Stmt {
    const start = this.expect(Tok.KwType, 'TYPE');
    const idTok = this.expect(Tok.Ident, 'a type name');

    if (this.at(Tok.Eq)) {
      this.next();
      // TYPE Name = (enum values) | ^type | SET OF type
      if (this.at(Tok.Caret)) {
        this.next();
        const inner = this.parseTypeExpr();
        this.endOfStatement();
        return {
          kind: 'TypeDef', name: can(idTok.text),
          def: { kind: 'Pointer', inner, range: this.rangeFrom(start) },
          range: this.rangeFrom(start),
        };
      }
      if (this.at(Tok.LParen)) {
        this.next();
        const values: string[] = [];
        for (;;) {
          const v = this.expect(Tok.Ident, 'an enumeration value');
          values.push(can(v.text));
          if (this.at(Tok.Comma)) {
            this.next();
            continue;
          }
          break;
        }
        this.expect(Tok.RParen, "')' to close the enumeration");
        this.endOfStatement();
        return {
          kind: 'TypeDef', name: can(idTok.text),
          def: { kind: 'Enum', values, range: this.rangeFrom(start) },
          range: this.rangeFrom(start),
        };
      }
      this.expect(Tok.KwSet, 'an enumeration "(...)", a pointer "^type" or SET OF');
      this.expect(Tok.KwOf, 'OF');
      const elem = this.parseTypeExpr();
      this.endOfStatement();
      return {
        kind: 'TypeDef', name: can(idTok.text),
        def: { kind: 'SetOf', elem, range: this.rangeFrom(start) },
        range: this.rangeFrom(start),
      };
    }

    // record form: TYPE Name  DECLARE f : t ... ENDTYPE
    const fields: Array<{ name: string; display: string; type: TypeExpr }> = [];
    for (;;) {
      if (this.at(Tok.KwEndType)) break;
      if (this.at(Tok.Eof)) throw this.incomplete('ENDTYPE', start);
      if (this.at(Tok.KwDeclare)) {
        this.next();
        const fTok = this.expect(Tok.Ident, 'a field name');
        this.expect(Tok.Colon, "':'");
        const fType = this.parseTypeExpr();
        fields.push({ name: can(fTok.text), display: fTok.text, type: fType });
        this.endOfStatement();
        continue;
      }
      throw this.err('syntax', 'Fields inside TYPE are written  DECLARE FieldName : Type', this.peek().range);
    }
    this.next(); // ENDTYPE
    return {
      kind: 'TypeDef', name: can(idTok.text),
      def: { kind: 'Record', fields, range: this.rangeFrom(start) },
      range: this.rangeFrom(start),
    };
  }

  private parseDefine(): Stmt {
    // DEFINE Vowels('A','E',...) : LetterSet  — sugar: constant set of the named set type.
    // We model it as a CONSTANT whose value is a set literal evaluated at runtime.
    const start = this.expect(Tok.KwDefine, 'DEFINE');
    const idTok = this.expect(Tok.Ident, 'an identifier');
    this.expect(Tok.LParen, "'('");
    const elems: Expr[] = [];
    if (!this.at(Tok.RParen)) {
      for (;;) {
        elems.push(this.parseExpr());
        if (this.at(Tok.Comma)) {
          this.next();
          continue;
        }
        break;
      }
    }
    this.expect(Tok.RParen, "')'");
    this.expect(Tok.Colon, "':'");
    this.expect(Tok.Ident, 'the set type name');
    this.endOfStatement();
    return {
      kind: 'ConstDecl', name: can(idTok.text), display: idTok.text,
      value: { kind: 'CallExpr', callee: '__setliteral', args: elems, range: this.rangeFrom(start) },
      range: this.rangeFrom(start),
    };
  }

  private parseClass(): Stmt {
    const start = this.expect(Tok.KwClass, 'CLASS');
    const idTok = this.expect(Tok.Ident, 'a class name');
    let superName: string | null = null;
    if (this.at(Tok.KwInherits)) {
      this.next();
      superName = can(this.expect(Tok.Ident, 'a superclass name').text);
    }
    this.endOfStatement();

    const members: ClassMember[] = [];
    for (;;) {
      if (this.at(Tok.KwEndClass)) break;
      if (this.at(Tok.Eof)) throw this.incomplete('ENDCLASS', start);
      members.push(this.parseClassMember());
    }
    this.next(); // ENDCLASS
    return { kind: 'ClassDef', name: can(idTok.text), superName, members, range: this.rangeFrom(start) };
  }

  private parseClassMember(): ClassMember {
    const start = this.peek();
    let vis: Visibility = 'default';
    if (this.at(Tok.KwPublic) || this.at(Tok.KwPrivate)) {
      vis = this.next().type === Tok.KwPublic ? 'public' : 'private';
    }

    if (this.at(Tok.KwDeclare)) {
      const decl = this.parseDeclare() as Extract<Stmt, { kind: 'VarDecl' }>;
      if (decl.names.length !== 1) {
        throw this.err('syntax', 'Class attributes are declared one at a time', start.range);
      }
      return {
        kind: 'attr', vis, type: decl.type, name: decl.names[0].name, display: decl.names[0].display,
        range: this.rangeFrom(start),
      };
    }
    // Attribute without DECLARE (guide style): PRIVATE Name : STRING
    if (this.at(Tok.Ident) && this.at(Tok.Colon, 1)) {
      const nameTok = this.next();
      this.next(); // ':'
      const type = this.parseTypeExpr();
      this.endOfStatement();
      return {
        kind: 'attr', vis, type, name: can(nameTok.text), display: nameTok.text,
        range: this.rangeFrom(start),
      };
    }
    if (this.at(Tok.KwProcedure)) {
      const def = this.parseProcedure() as Extract<Stmt, { kind: 'ProcedureDef' }>;
      return { kind: 'proc', vis, def, range: this.rangeFrom(start) };
    }
    if (this.at(Tok.KwFunction)) {
      const def = this.parseFunction() as Extract<Stmt, { kind: 'FunctionDef' }>;
      return { kind: 'func', vis, def, range: this.rangeFrom(start) };
    }
    throw this.err('syntax', 'Class members are DECLARE attributes, PROCEDUREs or FUNCTIONs', start.range);
  }

  private parseParams(): Param[] {
    const params: Param[] = [];
    if (this.at(Tok.RParen)) return params;
    let mode: ParamMode = 'in';
    for (;;) {
      if (this.at(Tok.KwByVal)) {
        mode = 'value';
        this.next();
      } else if (this.at(Tok.KwByRef)) {
        mode = 'ref';
        this.next();
      }
      const idTok = this.expect(Tok.Ident, 'a parameter name');
      this.expect(Tok.Colon, "':'");
      const type = this.parseTypeExpr();
      params.push({ name: can(idTok.text), display: idTok.text, type, mode, range: idTok.range });
      if (this.at(Tok.Comma)) {
        this.next();
        continue;
      }
      break;
    }
    return params;
  }

  private parseProcedure(): Stmt {
    const start = this.expect(Tok.KwProcedure, 'PROCEDURE');
    const idTok = this.expectMemberName('a procedure name');
    const params: Param[] = [];
    if (this.at(Tok.LParen)) {
      this.next();
      params.push(...this.parseParams());
      this.expect(Tok.RParen, "')' to close the parameter list");
    }
    this.endOfStatement();
    const body = this.parseStatementList(Tok.KwEndProcedure, start);
    this.next(); // ENDPROCEDURE
    this.optionalIdentifierAfter(idTok);
    return { kind: 'ProcedureDef', name: can(idTok.text), display: idTok.text, params, body, range: this.rangeFrom(start) };
  }

  private parseFunction(): Stmt {
    const start = this.expect(Tok.KwFunction, 'FUNCTION');
    const idTok = this.expect(Tok.Ident, 'a function name');
    const params: Param[] = [];
    if (this.at(Tok.LParen)) {
      this.next();
      params.push(...this.parseParams());
      this.expect(Tok.RParen, "')' to close the parameter list");
    }
    this.expect(Tok.KwReturns, 'RETURNS');
    const ret = this.parseTypeExpr();
    this.endOfStatement();
    const body = this.parseStatementList(Tok.KwEndFunction, start);
    this.next(); // ENDFUNCTION
    this.optionalIdentifierAfter(idTok);
    return {
      kind: 'FunctionDef', name: can(idTok.text), display: idTok.text, params, ret, body,
      range: this.rangeFrom(start),
    };
  }

  /** `ENDPROCEDURE Foo` style trailing identifier is accepted (some teachers write it). */
  private optionalIdentifierAfter(defTok: Token): void {
    if (this.at(Tok.Ident) && can(this.peek().text) === can(defTok.text)) this.next();
  }

  private parseIf(): Stmt {
    const start = this.expect(Tok.KwIf, 'IF');
    const cond = this.parseExpr();
    this.expect(Tok.KwThen, 'THEN');
    const then = this.parseStatementList(Tok.KwEndIf, start);

    const elseIfs: Array<{ cond: Expr; body: Stmt[] }> = [];
    let elseBody: Stmt[] | null = null;

    for (;;) {
      if (this.at(Tok.KwEndIf)) break;
      if (this.at(Tok.Eof)) throw this.incomplete('ENDIF', start);
      if (this.atElseIf()) {
        this.next(); // ELSE
        this.next(); // IF
        const eiCond = this.parseExpr();
        this.expect(Tok.KwThen, 'THEN');
        const eiBody = this.parseStatementList(Tok.KwEndIf, start);
        elseIfs.push({ cond: eiCond, body: eiBody });
        continue;
      }
      if (this.at(Tok.KwElse)) {
        this.next();
        elseBody = this.parseStatementList(Tok.KwEndIf, start);
        continue;
      }
      throw this.incomplete('ENDIF', start);
    }
    this.next(); // ENDIF
    return { kind: 'If', cond, then, elseIfs, else: elseBody, range: this.rangeFrom(start) };
  }

  private parseCase(): Stmt {
    const start = this.expect(Tok.KwCase, 'CASE');
    this.expect(Tok.KwOf, 'OF');
    const subject = this.parseExpr();
    // No endOfStatement here: the next line begins the first case value.

    const branches: CaseBranch[] = [];
    for (;;) {
      if (this.at(Tok.KwEndCase)) break;
      if (this.at(Tok.Eof)) throw this.incomplete('ENDCASE', start);
      branches.push(this.parseCaseBranch());
    }
    this.next(); // ENDCASE
    return { kind: 'Case', subject, branches, range: this.rangeFrom(start) };
  }

  /** True when the current token begins the next CASE branch's value list:
   *  a value-starting token on a new line, or IDENT followed by ':' / 'TO'
   *  (enum values). The line test keeps same-line statements flowing. */
  private atCaseValueBoundary(): boolean {
    const t = this.peek();
    if (t.type === Tok.Eof || t.type === Tok.KwEndCase || t.type === Tok.KwOtherwise) return true;
    const prev = this.ts[this.pos - 1];
    if (!prev || prev.range.start.line === t.range.start.line) return false;
    switch (t.type) {
      case Tok.IntLit:
      case Tok.RealLit:
      case Tok.StringLit:
      case Tok.CharLit:
      case Tok.Minus:
      case Tok.KwTrue:
      case Tok.KwFalse:
        return true;
      case Tok.Ident:
        return this.at(Tok.KwTo, 1) || this.at(Tok.Colon, 1);
      default:
        return false;
    }
  }

  private parseCaseBranch(): CaseBranch {
    const start = this.peek();
    if (this.at(Tok.KwOtherwise)) {
      this.next();
      this.expect(Tok.Colon, "':' after OTHERWISE");
      const body = this.parseStatementList(Tok.KwEndCase, null, () => this.atCaseValueBoundary());
      return { values: [], body, range: this.rangeFrom(start) };
    }
    const values: Array<{ lower: Expr; upper: Expr | null }> = [];
    for (;;) {
      const lower = this.parseExpr();
      let upper: Expr | null = null;
      if (this.at(Tok.KwTo)) {
        this.next();
        upper = this.parseExpr();
      }
      values.push({ lower, upper });
      if (this.at(Tok.Comma)) {
        this.next();
        continue;
      }
      break;
    }
    this.expect(Tok.Colon, "':' after the case value");
    const body = this.parseStatementList(Tok.KwEndCase, null, () => this.atCaseValueBoundary());
    return { values, body, range: this.rangeFrom(start) };
  }

  private parseWhile(): Stmt {
    const start = this.expect(Tok.KwWhile, 'WHILE');
    const cond = this.parseExpr();
    this.endOfStatement();
    const body = this.parseStatementList(Tok.KwEndWhile, start);
    this.next(); // ENDWHILE
    return { kind: 'While', cond, body, range: this.rangeFrom(start) };
  }

  private parseRepeat(): Stmt {
    const start = this.expect(Tok.KwRepeat, 'REPEAT');
    this.endOfStatement();
    const body = this.parseStatementList(Tok.KwUntil, start);
    this.next(); // UNTIL
    const cond = this.parseExpr();
    this.endOfStatement();
    return { kind: 'Repeat', body, cond, range: this.rangeFrom(start) };
  }

  private parseFor(): Stmt {
    const start = this.expect(Tok.KwFor, 'FOR');
    const varTok = this.expect(Tok.Ident, 'a loop variable');
    this.expect(Tok.Assign, "'←' (or '<-')");
    const from = this.parseExpr();
    this.expect(Tok.KwTo, 'TO');
    const to = this.parseExpr();
    let step: Expr | null = null;
    if (this.at(Tok.KwStep)) {
      this.next();
      step = this.parseExpr();
    }
    this.endOfStatement();
    const body = this.parseStatementList(Tok.KwNext, start);
    this.next(); // NEXT
    if (this.at(Tok.Ident)) this.next(); // optional loop variable repeat
    return {
      kind: 'For',
      loopVar: { name: can(varTok.text), display: varTok.text },
      from, to, step, body,
      range: this.rangeFrom(start),
    };
  }

  private parseInput(): Stmt {
    const start = this.expect(Tok.KwInput, 'INPUT');
    const target = this.parseExpr();
    if (!isLValue(target)) {
      throw this.err('syntax', 'INPUT needs a variable to store the value in', start.range);
    }
    this.endOfStatement();
    return { kind: 'Input', target, range: this.rangeFrom(start) };
  }

  private parseOutput(): Stmt {
    const start = this.next(); // OUTPUT or PRINT
    const values: Expr[] = [];
    if (!this.endsStatement()) {
      for (;;) {
        values.push(this.parseExpr());
        if (this.at(Tok.Comma)) {
          this.next();
          continue;
        }
        break;
      }
    }
    this.endOfStatement();
    return { kind: 'Output', values, range: this.rangeFrom(start) };
  }

  private endsStatement(): boolean {
    return this.at(Tok.Eof) || isBlockKeyword(this.peek().type) || this.atElseIf();
  }

  private parseCallStmt(): Stmt {
    const start = this.expect(Tok.KwCall, 'CALL');
    const expr = this.parseExpr();
    if (expr.kind !== 'CallExpr' && expr.kind !== 'MethodCall') {
      throw this.err('syntax', 'CALL must name a procedure or method', start.range);
    }
    this.endOfStatement();
    return { kind: 'CallStmt', call: expr, range: this.rangeFrom(start) };
  }

  private parseReturn(): Stmt {
    const start = this.expect(Tok.KwReturn, 'RETURN');
    let value: Expr | null = null;
    if (!this.endsStatement()) value = this.parseExpr();
    this.endOfStatement();
    return { kind: 'Return', value, range: this.rangeFrom(start) };
  }

  // ---- file handling statements -----------------------------------------

  private parseOpenFile(): Stmt {
    const start = this.expect(Tok.KwOpenFile, 'OPENFILE');
    const file = this.parseExpr();
    this.expect(Tok.KwFor, 'FOR');
    let mode: 'read' | 'write' | 'append' | 'random';
    if (this.at(Tok.KwRead)) mode = 'read';
    else if (this.at(Tok.KwWrite)) mode = 'write';
    else if (this.at(Tok.KwAppend)) mode = 'append';
    else if (this.at(Tok.KwRandom)) mode = 'random';
    else throw this.err('syntax', 'File mode is READ, WRITE, APPEND or RANDOM', this.peek().range);
    this.next();
    this.endOfStatement();
    return { kind: 'OpenFile', file, mode, range: this.rangeFrom(start) };
  }

  private parseCloseFile(): Stmt {
    const start = this.expect(Tok.KwCloseFile, 'CLOSEFILE');
    const file = this.parseExpr();
    this.endOfStatement();
    return { kind: 'CloseFile', file, range: this.rangeFrom(start) };
  }

  private parseReadFile(): Stmt {
    const start = this.expect(Tok.KwReadFile, 'READFILE');
    const file = this.parseExpr();
    this.expect(Tok.Comma, "','");
    const target = this.parseExpr();
    if (!isLValue(target)) throw this.err('syntax', 'READFILE needs a variable to store the line', start.range);
    this.endOfStatement();
    return { kind: 'ReadFile', file, target, range: this.rangeFrom(start) };
  }

  private parseWriteFile(): Stmt {
    const start = this.expect(Tok.KwWriteFile, 'WRITEFILE');
    const file = this.parseExpr();
    this.expect(Tok.Comma, "','");
    const value = this.parseExpr();
    this.endOfStatement();
    return { kind: 'WriteFile', file, value, range: this.rangeFrom(start) };
  }

  private parseSeek(): Stmt {
    const start = this.expect(Tok.KwSeek, 'SEEK');
    const file = this.parseExpr();
    this.expect(Tok.Comma, "','");
    const address = this.parseExpr();
    this.endOfStatement();
    return { kind: 'Seek', file, address, range: this.rangeFrom(start) };
  }

  private parseGetRecord(): Stmt {
    const start = this.expect(Tok.KwGetRecord, 'GETRECORD');
    const file = this.parseExpr();
    this.expect(Tok.Comma, "','");
    const target = this.parseExpr();
    this.endOfStatement();
    return { kind: 'GetRecord', file, target, range: this.rangeFrom(start) };
  }

  private parsePutRecord(): Stmt {
    const start = this.expect(Tok.KwPutRecord, 'PUTRECORD');
    const file = this.parseExpr();
    this.expect(Tok.Comma, "','");
    const value = this.parseExpr();
    this.endOfStatement();
    return { kind: 'PutRecord', file, value, range: this.rangeFrom(start) };
  }

  // ---- type expressions ---------------------------------------------------

  private parseTypeExpr(): TypeExpr {
    const start = this.peek();
    if (this.at(Tok.KwArray)) {
      this.next();
      this.expect(Tok.LBracket, "'[' after ARRAY");
      const dims: Array<{ lower: Expr | null; upper: Expr }> = [];
      for (;;) {
        // [l:u] or [u]
        const first = this.parseExpr();
        if (this.at(Tok.Colon)) {
          this.next();
          const upper = this.parseExpr();
          dims.push({ lower: first, upper });
        } else {
          dims.push({ lower: null, upper: first });
        }
        if (this.at(Tok.Comma)) {
          this.next();
          continue;
        }
        break;
      }
      this.expect(Tok.RBracket, "']'");
      this.expect(Tok.KwOf, 'OF');
      const elem = this.parseTypeExpr();
      return { kind: 'ArrayType', dims, elem, range: this.rangeFrom(start) };
    }
    if (this.at(Tok.KwSet)) {
      this.next();
      this.expect(Tok.KwOf, 'OF');
      const elem = this.parseTypeExpr();
      return { kind: 'SetType', elem, range: this.rangeFrom(start) };
    }
    if (this.at(Tok.Caret)) {
      this.next();
      const inner = this.parseTypeExpr();
      return { kind: 'PointerType', inner, range: this.rangeFrom(start) };
    }
    const idTok = this.expect(Tok.Ident, 'a type name');
    return { kind: 'TypeRef', name: can(idTok.text), range: idTok.range };
  }

  // ---- expressions ---------------------------------------------------------

  parseExpr(): Expr {
    return this.parseOr();
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.at(Tok.KwOr)) {
      const opTok = this.next();
      const right = this.parseAnd();
      left = { kind: 'Binary', op: 'OR', left, right, range: this.rangeFrom(opTok) };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseNot();
    while (this.at(Tok.KwAnd)) {
      const opTok = this.next();
      const right = this.parseNot();
      left = { kind: 'Binary', op: 'AND', left, right, range: this.rangeFrom(opTok) };
    }
    return left;
  }

  private parseNot(): Expr {
    if (this.at(Tok.KwNot)) {
      const opTok = this.next();
      const operand = this.parseNot();
      return { kind: 'Unary', op: 'NOT', operand, range: this.rangeFrom(opTok) };
    }
    return this.parseComparison();
  }

  private parseComparison(): Expr {
    let left = this.parseAdditive();
    while (this.atAny(Tok.Eq, Tok.Ne, Tok.Lt, Tok.Gt, Tok.Le, Tok.Ge)) {
      const opTok = this.next();
      const op = comparisonOp(opTok.type);
      const right = this.parseAdditive();
      left = { kind: 'Binary', op, left, right, range: opTok.range };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseTerm();
    while (this.atAny(Tok.Plus, Tok.Minus, Tok.Amp)) {
      const opTok = this.next();
      const op: BinaryOp = opTok.type === Tok.Plus ? '+' : opTok.type === Tok.Minus ? '-' : '&';
      const right = this.parseTerm();
      left = { kind: 'Binary', op, left, right, range: opTok.range };
    }
    return left;
  }

  private parseTerm(): Expr {
    let left = this.parseUnary();
    while (this.atAny(Tok.Star, Tok.Slash, Tok.KwDiv, Tok.KwMod)) {
      const opTok = this.next();
      const op: BinaryOp =
        opTok.type === Tok.Star ? '*' : opTok.type === Tok.Slash ? '/' : opTok.type === Tok.KwDiv ? 'DIV' : 'MOD';
      const right = this.parseUnary();
      left = { kind: 'Binary', op, left, right, range: opTok.range };
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.at(Tok.Minus)) {
      const opTok = this.next();
      const operand = this.parseUnary();
      if (operand.kind === 'IntLit') {
        return { kind: 'IntLit', value: -operand.value, range: this.rangeFrom(opTok) };
      }
      if (operand.kind === 'RealLit') {
        return { kind: 'RealLit', value: -operand.value, range: this.rangeFrom(opTok) };
      }
      return { kind: 'Unary', op: '-', operand, range: this.rangeFrom(opTok) };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    for (;;) {
      if (this.at(Tok.Dot)) {
        this.next();
        const nameTok = this.expectMemberName('a member name after "."');
        if (this.at(Tok.LParen)) {
          const args = this.parseArgs();
          expr = { kind: 'MethodCall', obj: expr, name: can(nameTok.text), args, range: this.rangeFrom(nameTok) };
        } else {
          expr = { kind: 'Field', obj: expr, name: can(nameTok.text), range: this.rangeFrom(nameTok) };
        }
        continue;
      }
      if (this.at(Tok.LBracket)) {
        this.next();
        const indices: Expr[] = [];
        for (;;) {
          indices.push(this.parseExpr());
          if (this.at(Tok.Comma)) {
            this.next();
            continue;
          }
          break;
        }
        this.expect(Tok.RBracket, "']'");
        // Fold chained indexing a[i][j] into one multi-dim node.
        if (expr.kind === 'Index') expr.indices.push(...indices);
        else expr = { kind: 'Index', base: expr, indices, range: expr.range };
        continue;
      }
      if (this.at(Tok.Caret)) {
        // postfix dereference: p^
        const caret = this.next();
        expr = { kind: 'Deref', ptr: expr, range: this.rangeFrom(caret) };
        continue;
      }
      break;
    }
    return expr;
  }

  private parseArgs(): Expr[] {
    this.expect(Tok.LParen, "'('");
    const args: Expr[] = [];
    if (!this.at(Tok.RParen)) {
      for (;;) {
        args.push(this.parseExpr());
        if (this.at(Tok.Comma)) {
          this.next();
          continue;
        }
        break;
      }
    }
    this.expect(Tok.RParen, "')' to close the argument list");
    return args;
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    switch (t.type) {
      case Tok.IntLit:
        this.next();
        return { kind: 'IntLit', value: t.value as number, range: t.range };
      case Tok.RealLit:
        this.next();
        return { kind: 'RealLit', value: t.value as number, range: t.range };
      case Tok.StringLit:
        this.next();
        return { kind: 'StringLit', value: t.value as string, range: t.range };
      case Tok.CharLit:
        this.next();
        return { kind: 'CharLit', value: t.value as string, range: t.range };
      case Tok.DateLit:
        this.next();
        return { kind: 'DateLit', text: t.text, range: t.range };
      case Tok.KwTrue:
      case Tok.KwFalse:
        this.next();
        return { kind: 'BoolLit', value: t.type === Tok.KwTrue, range: t.range };
      case Tok.LParen: {
        this.next();
        const inner = this.parseExpr();
        this.expect(Tok.RParen, "')' to close the parenthesised expression");
        return inner;
      }
      case Tok.Caret: {
        // ^x — address-of (prefix)
        this.next();
        const target = this.parsePostfix();
        return { kind: 'AddressOf', target, range: t.range };
      }
      case Tok.KwNew: {
        this.next();
        const classTok = this.expect(Tok.Ident, 'a class name after NEW');
        const args = this.at(Tok.LParen) ? this.parseArgs() : [];
        return { kind: 'New', className: can(classTok.text), args, range: this.rangeFrom(classTok) };
      }
      case Tok.KwSuper: {
        this.next();
        this.expect(Tok.Dot, "'.' after SUPER");
        const nameTok = this.expectMemberName('a member name after SUPER.');
        if (this.at(Tok.LParen)) {
          const args = this.parseArgs();
          // SUPER.New(...) — a super constructor call
          return {
            kind: 'MethodCall',
            obj: { kind: 'SuperRef', name: '', range: t.range },
            name: can(nameTok.text),
            args,
            range: this.rangeFrom(nameTok),
          };
        }
        return { kind: 'SuperRef', name: can(nameTok.text), range: this.rangeFrom(nameTok) };
      }
      case Tok.Ident: {
        this.next();
        if (this.at(Tok.LParen)) {
          const args = this.parseArgs();
          return { kind: 'CallExpr', callee: can(t.text), args, range: this.rangeFrom(t) };
        }
        return { kind: 'Ident', name: can(t.text), range: t.range };
      }
      default:
        throw this.err('syntax', `Expected a value but found ${describeToken(t)}`, t.range);
    }
  }
}

function comparisonOp(type: Tok): BinaryOp {
  switch (type) {
    case Tok.Eq: return '=';
    case Tok.Ne: return '<>';
    case Tok.Lt: return '<';
    case Tok.Gt: return '>';
    case Tok.Le: return '<=';
    case Tok.Ge: return '>=';
    default: throw new Error('unreachable comparison op');
  }
}

function endKeywordName(terminator: Tok): string {
  switch (terminator) {
    case Tok.KwEndIf: return 'ENDIF';
    case Tok.KwEndCase: return 'ENDCASE (or OTHERWISE)';
    case Tok.KwEndWhile: return 'ENDWHILE';
    case Tok.KwUntil: return 'UNTIL';
    case Tok.KwNext: return 'NEXT';
    case Tok.KwEndProcedure: return 'ENDPROCEDURE';
    case Tok.KwEndFunction: return 'ENDFUNCTION';
    case Tok.KwEndType: return 'ENDTYPE';
    case Tok.KwEndClass: return 'ENDCLASS';
    case Tok.KwElse: return 'ELSE or ENDIF';
    default: return endKeywordNameFallback(terminator);
  }
}

function endKeywordNameFallback(t: Tok): string {
  return `end of block (${String(t)})`;
}

export function isBlockKeyword(type: Tok): boolean {
  switch (type) {
    case Tok.KwElse:
    case Tok.KwEndIf:
    case Tok.KwEndCase:
    case Tok.KwOtherwise:
    case Tok.KwEndWhile:
    case Tok.KwUntil:
    case Tok.KwNext:
    case Tok.KwEndProcedure:
    case Tok.KwEndFunction:
    case Tok.KwEndType:
    case Tok.KwEndClass:
      return true;
    default:
      return false;
  }
}

/** Keywords that may begin a statement — these legitimately follow another
 *  statement (on the next source line). */
function startsStatement(type: Tok): boolean {
  switch (type) {
    case Tok.KwIf:
    case Tok.KwWhile:
    case Tok.KwFor:
    case Tok.KwRepeat:
    case Tok.KwCase:
    case Tok.KwDeclare:
    case Tok.KwConstant:
    case Tok.KwType:
    case Tok.KwDefine:
    case Tok.KwClass:
    case Tok.KwProcedure:
    case Tok.KwFunction:
    case Tok.KwInput:
    case Tok.KwOutput:
    case Tok.KwPrint:
    case Tok.KwCall:
    case Tok.KwReturn:
    case Tok.KwOpenFile:
    case Tok.KwCloseFile:
    case Tok.KwReadFile:
    case Tok.KwWriteFile:
    case Tok.KwSeek:
    case Tok.KwGetRecord:
    case Tok.KwPutRecord:
    case Tok.KwPublic:
    case Tok.KwPrivate:
    case Tok.KwSuper:
    case Tok.Ident:
      return true;
    default:
      return false;
  }
}

export function isLValue(e: Expr): boolean {
  return e.kind === 'Ident' || e.kind === 'Index' || e.kind === 'Field' || e.kind === 'Deref';
}

function describeToken(t: Token): string {
  if (t.type === Tok.Eof) return 'end of input';
  if (t.type === Tok.StringLit) return `string "${t.value}"`;
  if (t.type === Tok.Ident) return `identifier "${t.text}"`;
  return `"${t.text}"`;
}

/** Parse a full source string into a Program. */
export function parse(src: string): Stmt {
  return new Parser(src).parseProgram();
}

export { can as canonicalName };
