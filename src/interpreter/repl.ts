import type { Stmt } from './ast';
import { NGIBError } from './errors';
import { parse } from './parser';
import { Runner, type OutputLine, type RunPhase, type RunnerOptions } from './runner';
import type { FrameInfo } from './events';

/** One persistent REPL session: incremental, stateful execution.
 *
 *  Multi-line constructs: a line that leaves a block open (PROCEDURE…,
 *  IF…THEN, FOR…) is buffered until the closing keyword arrives; then the
 *  whole construct is defined/executed in order. */
export class ReplSession {
  readonly runner: Runner;
  private buffer: string[] = [];
  private bufferedFirstError: NGIBError | null = null;

  constructor(runner: Runner = new Runner()) {
    this.runner = runner;
  }

  get interp() {
    return this.runner.interp;
  }

  /** Submit one source line. Returns how the session handled it. */
  submit(line: string, opts: RunnerOptions = {}): ReplResult {
    this.buffer.push(line);
    const src = this.buffer.join('\n');
    let program: Stmt;
    try {
      program = parse(src);
    } catch (e) {
      if (e instanceof NGIBError && e.code === 'incomplete') {
        this.bufferedFirstError = this.bufferedFirstError ?? null;
        return { kind: 'continuation', phase: this.phase() };
      }
      // A real syntax error: drop the buffer so the user can retype cleanly.
      const err = e as NGIBError;
      const bufferWasEmpty = this.buffer.length === 1;
      this.buffer = [];
      this.bufferedFirstError = null;
      return { kind: bufferWasEmpty ? 'error' : 'error', phase: this.phase(), error: err };
    }
    this.buffer = [];
    this.bufferedFirstError = null;
    // Run; inline definitions register in globals, statements execute.
    // start() (not run()) so INPUT pauses for the UI to supply values.
    this.runner.start(program, { maxMs: 5000, ...opts });
    if (this.runner.lastError) {
      return { kind: 'error', phase: this.phase(), error: this.runner.lastError };
    }
    return { kind: 'ok', phase: this.phase(), outputs: this.takeOutputs() };
  }

  /** True while the session is inside an unfinished multi-line construct. */
  get inContinuation(): boolean {
    return this.buffer.length > 0;
  }

  continuationDepth(): number {
    return this.buffer.length;
  }

  reset(): void {
    this.buffer = [];
    this.runner.interp.files.reset();
    // Fresh interpreter state.
    const vars = this.runner.interp.globals.vars;
    const routines = this.runner.interp.globals.routines;
    const types = this.runner.interp.globals.types;
    const classes = this.runner.interp.globals.classes;
    vars.clear();
    routines.clear();
    types.clear();
    classes.clear();
  }

  takeOutputs(): OutputLine[] {
    const out = this.runner.outputs.slice();
    this.runner.outputs.length = 0;
    return out;
  }

  private phase(): RunPhase {
    return this.runner.phase;
  }
}

export interface ReplResult {
  kind: 'ok' | 'continuation' | 'error';
  phase: RunPhase;
  outputs?: OutputLine[];
  error?: NGIBError;
  /** Frames at pause time, for the debugger panel. */
  frames?: FrameInfo[];
}
