import type { Stmt } from './ast';
import { NGIBError, StopExecution } from './errors';
import { Interpreter } from './interpreter';
import { parse } from './parser';
import type { ExecEvent, FrameInfo } from './events';

export type RunPhase = 'idle' | 'running' | 'awaiting-input' | 'paused' | 'done' | 'error';

export interface OutputLine {
  text: string;
  line: number;
  stack: FrameInfo[];
}

export interface RunnerOptions {
  /** Preloaded INPUT lines, consumed in order before interactive prompting. */
  inputs?: string[];
  /** Wall-clock budget before a timeout error (default 5s). */
  maxMs?: number;
  breakpoints?: Iterable<number>;
}

/** Drives a single execution: pumps the interpreter generator, enforces
 *  stepping semantics, feeds INPUT, applies breakpoints and timeouts. */
export class Runner {
  readonly interp: Interpreter;
  phase: RunPhase = 'idle';
  outputs: OutputLine[] = [];
  lastError: NGIBError | null = null;
  breakpoints = new Set<number>();

  private gen: Generator<ExecEvent, void, unknown> | null = null;
  private inputs: string[] = [];
  private maxMs = 5000;
  private startedAt = 0;
  private eventCount = 0;
  private stopRequested = false;
  /** When set, the pump pauses on the matching next 'step' event. */
  private stepPause: null | { mode: 'always' } | { mode: 'over'; depth: number } = null;
  /** What to do with a 'step' event when nothing special is armed. */
  private stepPolicy: 'ignore' | 'breakpoints' = 'breakpoints';
  private pendingInput: ExecEvent | null = null;

  constructor(interp: Interpreter = new Interpreter()) {
    this.interp = interp;
  }

  /** Begin executing a parsed program. Returns the phase after the first pump. */
  start(program: Stmt, opts: RunnerOptions = {}): RunPhase {
    this.inputs = opts.inputs ? [...opts.inputs] : [];
    this.maxMs = opts.maxMs ?? 5000;
    if (opts.breakpoints) for (const b of opts.breakpoints) this.breakpoints.add(b);
    this.startedAt = Date.now();
    this.phase = 'running';
    this.gen = this.interp.execProgram(program.kind === 'Program' ? program.body : [program]);
    return this.pump();
  }

  /** Run straight through (start + continue), consuming queued inputs. */
  run(program: Stmt, opts: RunnerOptions = {}): RunPhase {
    this.start(program, opts);
    while (this.phase === 'running' || this.phase === 'awaiting-input') {
      if (this.phase === 'awaiting-input') this.supplyInput(this.inputs.shift() ?? '');
      else this.continueExec();
    }
    return this.phase;
  }

  // ---- controls -----------------------------------------------------------

  continueExec(): RunPhase {
    if (this.phase !== 'running' && this.phase !== 'paused') return this.phase;
    this.stepPause = null;
    this.stepPolicy = 'breakpoints';
    this.phase = 'running';
    return this.pump();
  }

  stepOver(): RunPhase {
    if (this.phase !== 'paused' && this.phase !== 'running') return this.phase;
    this.armPauseFromCurrentDepth();
    this.phase = 'running';
    return this.pump();
  }

  stepInto(): RunPhase {
    if (this.phase !== 'paused' && this.phase !== 'running') return this.phase;
    this.stepPause = { mode: 'always' };
    this.phase = 'running';
    return this.pump();
  }

  private armPauseFromCurrentDepth(): void {
    // Depth of the current execution point: use the top frame stack size.
    const depth = this.lastStack ? this.lastStack.length : 1;
    this.stepPause = { mode: 'over', depth };
  }

  /** Frames at the last pause point (innermost first) — debugger panel data. */
  lastStack: FrameInfo[] | null = null;

  requestStop(): void {
    this.stopRequested = true;
  }

  /** Feed one INPUT line (interactive path). */
  supplyInput(raw: string): RunPhase {
    if (this.phase !== 'awaiting-input' || !this.gen) return this.phase;
    this.pendingInput = null;
    this.phase = 'running';
    try {
      this.gen.next(raw);
    } catch (e) {
      return this.handleThrow(e);
    }
    return this.pump();
  }

  /** Current pending INPUT event, when phase is awaiting-input. */
  get inputEvent(): ExecEvent | null {
    return this.phase === 'awaiting-input' ? this.pendingInput : null;
  }

  // ---- pump -----------------------------------------------------------------

  private pump(): RunPhase {
    if (!this.gen) return this.phase;
    for (;;) {
      if (this.stopRequested) {
        this.gen.return(undefined as unknown as void);
        this.phase = 'done';
        return this.phase;
      }
      if (++this.eventCount % 2048 === 0 && Date.now() - this.startedAt > this.maxMs) {
        this.phase = 'error';
        this.lastError = new NGIBError('runtime', 'timeout', 'Execution timed out — check for infinite loops', this.lastRange);
        this.gen.return(undefined as unknown as void);
        return this.phase;
      }

      let r: IteratorResult<ExecEvent, void>;
      try {
        r = this.gen.next();
      } catch (e) {
        return this.handleThrow(e);
      }

      if (r.done) {
        this.phase = 'done';
        return this.phase;
      }

      const ev = r.value;
      switch (ev.type) {
        case 'step': {
          this.lastStack = ev.stack;
          if (this.stepPause) {
            if (this.stepPause.mode === 'always') {
              this.phase = 'paused';
              return this.phase;
            }
            if (ev.stack.length <= this.stepPause.depth) {
              this.phase = 'paused';
              return this.phase;
            }
          } else if (this.stepPolicy === 'breakpoints' && this.breakpoints.has(ev.range.start.line)) {
            this.phase = 'paused';
            return this.phase;
          }
          break;
        }
        case 'output': {
          this.lastStack = ev.stack;
          this.outputs.push({ text: ev.text, line: ev.range.start.line, stack: ev.stack });
          break;
        }
        case 'input': {
          this.lastStack = ev.stack;
          if (this.inputs.length > 0) {
            const next = this.inputs.shift()!;
            try {
              this.gen.next(next);
            } catch (e) {
              return this.handleThrow(e);
            }
            break;
          }
          this.pendingInput = ev;
          this.phase = 'awaiting-input';
          return this.phase;
        }
        case 'result':
        case 'call':
        case 'return':
          break;
      }
    }
  }

  private lastRange = { start: { offset: 0, line: 1, col: 0 }, end: { offset: 0, line: 1, col: 0 } };

  private handleThrow(e: unknown): RunPhase {
    if (e instanceof StopExecution) {
      this.phase = 'done';
      return this.phase;
    }
    if (e instanceof NGIBError) {
      this.lastError = e;
      if (e.range) this.lastRange = e.range;
      this.phase = 'error';
      return this.phase;
    }
    this.lastError = new NGIBError('runtime', 'internal', e instanceof Error ? e.message : String(e));
    this.phase = 'error';
    return this.phase;
  }
}

export interface RunResult {
  outputs: OutputLine[];
  error: NGIBError | null;
  interp: Interpreter;
}

/** Convenience for tests and one-shot runs: execute source to completion. */
export function runSource(src: string, opts: RunnerOptions = {}): RunResult {
  const program = parse(src);
  const runner = new Runner();
  runner.run(program, opts);
  return { outputs: runner.outputs, error: runner.lastError, interp: runner.interp };
}
