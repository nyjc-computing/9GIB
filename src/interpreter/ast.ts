import type { Range } from './errors';

export type BinaryOp =
  | '+' | '-' | '*' | '/' | 'DIV' | 'MOD' | '&' | '=' | '<>' | '<' | '>' | '<=' | '>=' | 'AND' | 'OR';
export type UnaryOp = '-' | 'NOT';

export type PrimitiveTypeName = 'INTEGER' | 'REAL' | 'CHAR' | 'STRING' | 'BOOLEAN' | 'DATE';

/** Node base: every node knows its source range so diagnostics and the debugger
 *  (current-line highlighting, console attribution) can find it. */
export interface NodeBase {
  range: Range;
}

export type TypeExpr =
  | ({ kind: 'TypeRef'; name: string } & NodeBase) // primitive or user-defined by name
  | ({ kind: 'ArrayType'; dims: Array<{ lower: Expr | null; upper: Expr }>; elem: TypeExpr } & NodeBase)
  | ({ kind: 'SetType'; elem: TypeExpr } & NodeBase)
  | ({ kind: 'PointerType'; inner: TypeExpr } & NodeBase);

export type Expr =
  | ({ kind: 'IntLit'; value: number } & NodeBase)
  | ({ kind: 'RealLit'; value: number } & NodeBase)
  | ({ kind: 'StringLit'; value: string } & NodeBase)
  | ({ kind: 'CharLit'; value: string } & NodeBase)
  | ({ kind: 'BoolLit'; value: boolean } & NodeBase)
  | ({ kind: 'DateLit'; text: string } & NodeBase)
  | ({ kind: 'Ident'; name: string } & NodeBase) // canonical lower-case name
  | ({ kind: 'Index'; base: Expr; indices: Expr[] } & NodeBase)
  | ({ kind: 'Field'; obj: Expr; name: string } & NodeBase) // canonical lower-case field
  | ({ kind: 'Deref'; ptr: Expr } & NodeBase) // p^
  | ({ kind: 'AddressOf'; target: Expr } & NodeBase) // ^x
  | ({ kind: 'Unary'; op: UnaryOp; operand: Expr } & NodeBase)
  | ({ kind: 'Binary'; op: BinaryOp; left: Expr; right: Expr } & NodeBase)
  | ({ kind: 'CallExpr'; callee: string; args: Expr[] } & NodeBase) // function or builtin call
  | ({ kind: 'MethodCall'; obj: Expr; name: string; args: Expr[] } & NodeBase)
  | ({ kind: 'New'; className: string; args: Expr[] } & NodeBase)
  | ({ kind: 'SuperNew'; args: Expr[] } & NodeBase) // SUPER.NEW(...) as expression
  | ({ kind: 'SuperRef'; name: string } & NodeBase); // SUPER.field access

export type ParamMode = 'in' | 'value' | 'ref'; // unspecified / BYVAL / BYREF

export interface Param {
  name: string; // canonical lower-case
  display: string; // as written
  type: TypeExpr;
  mode: ParamMode;
  range: Range;
}

export type Stmt =
  | ({ kind: 'Program'; body: Stmt[] } & NodeBase)
  | ({ kind: 'Empty'; } & NodeBase)
  | ({ kind: 'VarDecl'; names: Array<{ name: string; display: string }>; type: TypeExpr } & NodeBase)
  | ({ kind: 'ConstDecl'; name: string; display: string; value: Expr } & NodeBase)
  | ({ kind: 'TypeDef'; name: string; def: TypeDef } & NodeBase)
  | ({ kind: 'Assign'; target: Expr; value: Expr } & NodeBase)
  | ({ kind: 'CallStmt'; call: Expr } & NodeBase) // CALL Foo(...) or bare Sub(...)
  | ({ kind: 'ExprStmt'; expr: Expr } & NodeBase) // REPL expression result
  | ({ kind: 'Output'; values: Expr[] } & NodeBase)
  | ({ kind: 'Input'; target: Expr } & NodeBase)
  | ({ kind: 'If'; cond: Expr; then: Stmt[]; elseIfs: Array<{ cond: Expr; body: Stmt[] }>; else: Stmt[] | null } & NodeBase)
  | ({ kind: 'Case'; subject: Expr; branches: CaseBranch[] } & NodeBase)
  | ({ kind: 'While'; cond: Expr; body: Stmt[] } & NodeBase)
  | ({ kind: 'Repeat'; body: Stmt[]; cond: Expr } & NodeBase)
  | ({ kind: 'For'; loopVar: { name: string; display: string }; from: Expr; to: Expr; step: Expr | null; body: Stmt[] } & NodeBase)
  | ({ kind: 'Return'; value: Expr | null } & NodeBase)
  | ({ kind: 'ProcedureDef'; name: string; display: string; params: Param[]; body: Stmt[] } & NodeBase)
  | ({ kind: 'FunctionDef'; name: string; display: string; params: Param[]; ret: TypeExpr; body: Stmt[] } & NodeBase)
  | ({ kind: 'ClassDef'; name: string; superName: string | null; members: ClassMember[] } & NodeBase)
  | ({ kind: 'OpenFile'; file: Expr; mode: 'read' | 'write' | 'append' | 'random' } & NodeBase)
  | ({ kind: 'CloseFile'; file: Expr } & NodeBase)
  | ({ kind: 'ReadFile'; file: Expr; target: Expr } & NodeBase)
  | ({ kind: 'WriteFile'; file: Expr; value: Expr } & NodeBase)
  | ({ kind: 'Seek'; file: Expr; address: Expr } & NodeBase)
  | ({ kind: 'GetRecord'; file: Expr; target: Expr } & NodeBase)
  | ({ kind: 'PutRecord'; file: Expr; value: Expr } & NodeBase);

export interface CaseBranch {
  /** null values = OTHERWISE. */
  values: Array<{ lower: Expr; upper: Expr | null }>;
  body: Stmt[];
  range: Range;
}

export type TypeDef =
  | ({ kind: 'Enum'; values: string[] } & NodeBase) // canonical lower-case value names
  | ({ kind: 'Pointer'; inner: TypeExpr } & NodeBase)
  | ({ kind: 'Record'; fields: Array<{ name: string; display: string; type: TypeExpr }> } & NodeBase)
  | ({ kind: 'SetOf'; elem: TypeExpr } & NodeBase);

export type Visibility = 'public' | 'private' | 'default';

export type ClassMember =
  | ({ vis: Visibility; type: TypeExpr; name: string; display: string; kind: 'attr' } & NodeBase)
  | ({ vis: Visibility; kind: 'proc'; def: Extract<Stmt, { kind: 'ProcedureDef' }> } & NodeBase)
  | ({ vis: Visibility; kind: 'func'; def: Extract<Stmt, { kind: 'FunctionDef' }> } & NodeBase);

/** Names are canonicalised to lower case for lookup (the guide treats identifiers
 *  as case-insensitive). `display` keeps the original spelling for output. */
