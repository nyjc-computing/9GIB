import type { Env } from './env';
import type { Range } from './errors';
import type { Value } from './values';

export interface FrameInfo {
  name: string;
  /** Execution point of THIS frame (the call site or current statement). */
  range: Range;
  env: Env;
  isGlobal: boolean;
}

/** Events the evaluator yields to the Runner. Expressions delegate nested
 *  calls with `yield*`, so every event bubbles from the innermost frame and
 *  carries the interpreter's own routine stack. */
export type ExecEvent =
  | { type: 'step'; range: Range; stack: FrameInfo[]; env: Env }
  | { type: 'output'; text: string; range: Range; stack: FrameInfo[] }
  | { type: 'input'; range: Range; stack: FrameInfo[] }
  | { type: 'result'; value: Value; range: Range }
  | { type: 'call'; name: string; stack: FrameInfo[] }
  | { type: 'return'; name: string; value: Value; stack: FrameInfo[] };
