import { describe, expect, it } from 'vitest';
import { parse } from '../src/interpreter/parser';
import { Runner } from '../src/interpreter/runner';
import { ReplSession } from '../src/interpreter/repl';

describe('debugger stepping', () => {
  const src = `A ← 1
B ← 2
C ← A + B
OUTPUT C`;

  it('runs to completion when started without stepping', () => {
    const runner = new Runner();
    runner.start(parse(src));
    expect(runner.phase).toBe('done');
    expect(runner.outputs.map((o) => o.text)).toEqual(['3']);
  });

  it('starts paused when a breakpoint is pre-armed', () => {
    const runner = new Runner();
    runner.start(parse(src));
    // continue mode → done; now check breakpoints on a fresh run
    const r2 = new Runner();
    r2.breakpoints.add(3);
    r2.start(parse(src));
    // start() pumps with breakpoints armed → pauses at line 3
    expect(r2.phase).toBe('paused');
    expect(r2.lastStack?.[0]?.range.start.line).toBe(3);
    r2.continueExec();
    expect(r2.phase).toBe('done');
    expect(r2.outputs.map((o) => o.text)).toEqual(['3']);
  });

  it('stepOver does not descend into calls', () => {
    const src2 = `PROCEDURE Inner()
  OUTPUT "inside"
ENDPROCEDURE
CALL Inner()
OUTPUT "after"`;
    const runner = new Runner();
    runner.start(parse(src2));
    expect(runner.phase).toBe('done');

    const r2 = new Runner();
    r2.breakpoints.add(4); // CALL Inner()
    r2.start(parse(src2));
    expect(r2.phase).toBe('paused');
    const depthAtCall = r2.lastStack!.length;
    r2.stepOver();
    // stepOver pauses at next statement at depth <= depthAtCall — the OUTPUT
    // "after" line (inside the procedure is deeper).
    expect(r2.phase).toBe('paused');
    expect(r2.lastStack!.length).toBeLessThanOrEqual(depthAtCall);
    expect(r2.lastStack![0].range.start.line).toBe(5);
    // "inside" was printed as a side effect of running through Inner
    expect(r2.outputs.map((o) => o.text)).toEqual(['inside']);
    r2.continueExec();
    expect(r2.outputs.map((o) => o.text)).toEqual(['inside', 'after']);
  });

  it('stepInto descends into calls', () => {
    const src2 = `PROCEDURE Show()
  OUTPUT "shown"
ENDPROCEDURE
CALL Show()`;
    const r = new Runner();
    r.breakpoints.add(4);
    r.start(parse(src2));
    expect(r.phase).toBe('paused');
    r.stepInto(); // descends into the procedure body
    expect(r.phase).toBe('paused');
    expect(r.lastStack![0].range.start.line).toBe(2);
    expect(r.lastStack![0].name).toBe('Show');
    expect(r.lastStack![1].name).toBe('program');
  });

  it('waits for input when the queue is empty', () => {
    const r = new Runner();
    r.start(parse('INPUT X\nOUTPUT X * 2'));
    expect(r.phase).toBe('awaiting-input');
    expect(r.inputEvent?.type).toBe('input');
    r.supplyInput('21');
    expect(r.phase).toBe('done');
    expect(r.outputs.map((o) => o.text)).toEqual(['42']);
  });

  it('times out runaway loops', () => {
    const r = new Runner();
    r.start(parse('x ← 0\nWHILE TRUE\n  x ← x + 1\nENDWHILE'), { maxMs: 120 });
    expect(r.phase).toBe('error');
    expect(r.lastError?.code).toBe('timeout');
  });

  it('exposes the frame chain with per-frame envs', () => {
    const src2 = `FUNCTION Add(a : INTEGER) RETURNS INTEGER
  RETURN a + 1
ENDFUNCTION
OUTPUT Add(2)`;
    const r = new Runner();
    r.breakpoints.add(2);
    r.start(parse(src2));
    expect(r.phase).toBe('paused');
    const frames = r.lastStack!;
    expect(frames[0].name).toBe('Add');
    expect(frames[0].env.vars.has('a')).toBe(true);
    expect(frames[1].name).toBe('program');
    // globals visible from the function frame
    expect(frames[0].env.findVarEnv('nope')).toBeNull();
  });
});

describe('repl session', () => {
  it('executes lines incrementally with shared state', () => {
    const s = new ReplSession();
    const r1 = s.submit('Total ← 0');
    expect(r1.kind).toBe('ok');
    const r2 = s.submit('Total ← Total + 5');
    expect(r2.kind).toBe('ok');
    const r3 = s.submit('OUTPUT Total');
    expect(r3.kind).toBe('ok');
    expect(r3.outputs!.map((o) => o.text)).toEqual(['5']);
  });

  it('buffers multi-line constructs', () => {
    const s = new ReplSession();
    expect(s.submit('PROCEDURE Greet()').kind).toBe('continuation');
    expect(s.submit('  OUTPUT "hi"').kind).toBe('continuation');
    const done = s.submit('ENDPROCEDURE');
    expect(done.kind).toBe('ok');
    const call = s.submit('CALL Greet()');
    expect(call.outputs!.map((o) => o.text)).toEqual(['hi']);
  });

  it('buffers IF blocks entered interactively', () => {
    const s = new ReplSession();
    expect(s.submit('x ← 3').kind).toBe('ok');
    expect(s.submit('IF x > 2 THEN').kind).toBe('continuation');
    expect(s.submit('OUTPUT "big"').kind).toBe('continuation');
    const done = s.submit('ENDIF');
    expect(done.kind).toBe('ok');
    expect(done.outputs!.map((o) => o.text)).toEqual(['big']);
  });

  it('evaluates bare expressions', () => {
    const s = new ReplSession();
    const r = s.submit('1 + 2 * 3');
    expect(r.kind).toBe('ok');
    // result surfaced via runner events — check via globals-less run
    expect(s.runner.phase).toBe('done');
  });

  it('reports syntax errors without losing state', () => {
    const s = new ReplSession();
    s.submit('X ← 10');
    const r = s.submit('OUTPUT ]');
    expect(r.kind).toBe('error');
    expect(r.error).toBeDefined();
    const r2 = s.submit('OUTPUT X');
    expect(r2.outputs!.map((o) => o.text)).toEqual(['10']);
  });

  it('declares procedures before use in later lines', () => {
    const s = new ReplSession();
    s.submit('PROCEDURE Twice(BYREF N : INTEGER)\n  N ← N * 2\nENDPROCEDURE');
    s.submit('V ← 21');
    const r = s.submit('CALL Twice(V)');
    expect(r.kind).toBe('ok');
    expect(s.submit('OUTPUT V').outputs!.map((o) => o.text)).toEqual(['42']);
  });
});
