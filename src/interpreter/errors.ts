/** Source position: `offset` is 0-based within the source string, `line` is 1-based,
 *  `col` is 0-based. `end` positions are exclusive. */
export interface Pos {
  offset: number;
  line: number;
  col: number;
}

export interface Range {
  start: Pos;
  end: Pos;
}

export type NGIBErrorStage = 'lex' | 'parse' | 'runtime' | 'input';

/** Machine-readable codes so the REPL can distinguish e.g. an incomplete
 *  block (enter continuation mode) from a genuine syntax error. */
export type NGIBErrorCode =
  | 'incomplete'
  | 'syntax'
  | 'unterminated-string'
  | 'bad-char-literal'
  | 'unexpected-char'
  | 'unknown-identifier'
  | 'not-a-variable'
  | 'not-lvalue'
  | 'bad-index'
  | 'bad-arity'
  | 'bad-type'
  | 'bad-value'
  | 'division-by-zero'
  | 'no-return-value'
  | 'out-of-bounds'
  | 'const-assign'
  | 'file-error'
  | 'next-mismatch'
  | 'stack-overflow'
  | 'timeout'
  | 'stopped'
  | 'internal';

export class NGIBError extends Error {
  readonly code: NGIBErrorCode;
  readonly stage: NGIBErrorStage;
  readonly range?: Range;

  constructor(stage: NGIBErrorStage, code: NGIBErrorCode, message: string, range?: Range) {
    super(message);
    this.name = 'NGIBError';
    this.stage = stage;
    this.code = code;
    this.range = range;
  }

  /** "line 4: ..." style prefix used everywhere diagnostics are shown. */
  describe(): string {
    const where = this.range
      ? this.range.start.line === this.range.end.line
        ? `line ${this.range.start.line}`
        : `line ${this.range.start.line}-${this.range.end.line}`
      : null;
    return where ? `${where}: ${this.message}` : this.message;
  }
}

/** Thrown by the host (debugger UI) into the interpreter generator to abort execution. */
export class StopExecution extends Error {
  constructor() {
    super('Execution stopped');
    this.name = 'StopExecution';
  }
}
