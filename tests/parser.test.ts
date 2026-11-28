import { describe, expect, it } from 'vitest';
import { parse } from '../src/interpreter/parser';
import { NGIBError } from '../src/interpreter/errors';

const kinds = (src: string) => {
  const prog = parse(src);
  return prog.kind === 'Program' ? prog.body.map((s) => s.kind) : [prog.kind];
};

describe('parser', () => {
  it('parses assignment and output', () => {
    expect(kinds('X ← 5')).toEqual(['Assign']);
    expect(kinds('X <- 5')).toEqual(['Assign']);
    expect(kinds('OUTPUT "You have ", Lives, " lives left"')).toEqual(['Output']);
    expect(kinds('INPUT Answer')).toEqual(['Input']);
  });

  it('parses declarations and constants', () => {
    expect(kinds('DECLARE Counter : INTEGER')).toEqual(['VarDecl']);
    expect(kinds('DECLARE A, B, C : INTEGER')).toEqual(['VarDecl']);
    expect(kinds('DECLARE StudentNames : ARRAY[1:30] OF STRING')).toEqual(['VarDecl']);
    expect(kinds('DECLARE Grid : ARRAY[1:3,1:3] OF CHAR')).toEqual(['VarDecl']);
    expect(kinds('CONSTANT HourlyRate = 6.50')).toEqual(['ConstDecl']);
  });

  it('parses IF with ELSE IF chain', () => {
    const kinds1 = kinds('IF a > b THEN\n  OUTPUT 1\nENDIF');
    expect(kinds1).toEqual(['If']);
    const src = 'IF a THEN\n  OUTPUT 1\nELSE IF b THEN\n  OUTPUT 2\nELSE\n  OUTPUT 3\nENDIF';
    const prog = parse(src);
    const ifStmt = prog.kind === 'Program' ? prog.body[0] : null;
    expect(ifStmt?.kind).toBe('If');
    if (ifStmt?.kind === 'If') {
      expect(ifStmt.elseIfs.length).toBe(1);
      expect(ifStmt.else?.length).toBe(1);
    }
  });

  it('parses one-line IF', () => {
    expect(kinds('IF x THEN OUTPUT 1 ELSE OUTPUT 2 ENDIF')).toEqual(['If']);
  });

  it('parses CASE with ranges and OTHERWISE', () => {
    const src = 'CASE OF Move\n  1 TO 3 : OUTPUT "low"\n  4, 5 : OUTPUT "mid"\n  OTHERWISE : OUTPUT "hi"\nENDCASE';
    const prog = parse(src);
    const caseStmt = prog.kind === 'Program' ? prog.body[0] : null;
    expect(caseStmt?.kind).toBe('Case');
    if (caseStmt?.kind === 'Case') {
      expect(caseStmt.branches.length).toBe(3);
      expect(caseStmt.branches[0].values[0].upper).not.toBeNull();
      expect(caseStmt.branches[1].values.length).toBe(2);
      expect(caseStmt.branches[2].values.length).toBe(0);
    }
  });

  it('parses loops', () => {
    expect(kinds('FOR i ← 1 TO 10\n  OUTPUT i\nNEXT i')).toEqual(['For']);
    expect(kinds('FOR i ← 10 TO 1 STEP -1\n  OUTPUT i\nNEXT')).toEqual(['For']);
    expect(kinds('WHILE x > 9\n  x ← x - 9\nENDWHILE')).toEqual(['While']);
    expect(kinds('REPEAT\n  x ← x + 1\nUNTIL x >= 5')).toEqual(['Repeat']);
  });

  it('parses procedures and functions with parameter modes', () => {
    const prog = parse('PROCEDURE SWAP(BYREF X : INTEGER, Y : INTEGER)\n  Temp ← X\n  X ← Y\n  Y ← Temp\nENDPROCEDURE');
    const proc = prog.kind === 'Program' ? prog.body[0] : null;
    expect(proc?.kind).toBe('ProcedureDef');
    if (proc?.kind === 'ProcedureDef') {
      expect(proc.params[0].mode).toBe('ref');
      expect(proc.params[1].mode).toBe('ref'); // mode persists
    }
    const f = parse('FUNCTION Max(a : INTEGER, b : INTEGER) RETURNS INTEGER\n  RETURN 1\nENDFUNCTION');
    const fn = f.kind === 'Program' ? f.body[0] : null;
    expect(fn?.kind).toBe('FunctionDef');
    if (fn?.kind === 'FunctionDef') {
      expect(fn.params[0].mode).toBe('in');
      expect(fn.ret.kind).toBe('TypeRef');
    }
  });

  it('parses user-defined types', () => {
    expect(kinds('TYPE Season = (Spring, Summer, Autumn, Winter)')).toEqual(['TypeDef']);
    expect(kinds('TYPE TIntPointer = ^INTEGER')).toEqual(['TypeDef']);
    expect(kinds('TYPE LetterSet = SET OF CHAR')).toEqual(['TypeDef']);
    expect(kinds('TYPE StudentRecord\n  DECLARE LastName : STRING\nENDTYPE')).toEqual(['TypeDef']);
    expect(kinds("DEFINE Vowels('A','E') : LetterSet")).toEqual(['ConstDecl']);
  });

  it('parses classes', () => {
    const src = `CLASS Pet
  PRIVATE Name : STRING
  PUBLIC PROCEDURE NEW(GivenName : STRING)
    Name ← GivenName
  ENDPROCEDURE
ENDCLASS`;
    const prog = parse(src);
    const cls = prog.kind === 'Program' ? prog.body[0] : null;
    expect(cls?.kind).toBe('ClassDef');
    if (cls?.kind === 'ClassDef') {
      expect(cls.members.length).toBe(2);
      expect(cls.members[0].kind).toBe('attr');
      expect(cls.members[0].vis).toBe('private');
    }
    const inh = parse('CLASS Cat INHERITS Pet\nENDCLASS');
    const cls2 = inh.kind === 'Program' ? inh.body[0] : null;
    expect(cls2?.kind === 'ClassDef' && cls2.superName).toBe('pet');
  });

  it('parses OOP expressions', () => {
    expect(kinds('MyCat ← NEW Cat("Kitty", "Shorthaired")')).toEqual(['Assign']);
    expect(kinds('Player.SetAttempts(5)')).toEqual(['CallStmt']);
    expect(kinds('OUTPUT Player.GetAttempts()')).toEqual(['Output']);
    expect(kinds('SUPER.NEW(GivenName)')).toEqual(['CallStmt']);
  });

  it('parses pointer syntax', () => {
    expect(kinds('MyPointer ← ^ThisSeason')).toEqual(['Assign']);
    expect(kinds('NextSeason ← MyPointer^ + 1')).toEqual(['Assign']);
  });

  it('parses file handling', () => {
    expect(kinds('OPENFILE "FileA.txt" FOR READ')).toEqual(['OpenFile']);
    expect(kinds('OPENFILE "F.Dat" FOR RANDOM')).toEqual(['OpenFile']);
    expect(kinds('READFILE "FileA.txt", LineOfText')).toEqual(['ReadFile']);
    expect(kinds('WRITEFILE "FileB.txt", "----"')).toEqual(['WriteFile']);
    expect(kinds('CLOSEFILE "FileA.txt"')).toEqual(['CloseFile']);
    expect(kinds('SEEK "StudentFile.Dat", Position')).toEqual(['Seek']);
    expect(kinds('GETRECORD "F", Pupil')).toEqual(['GetRecord']);
    expect(kinds('PUTRECORD "F", NewPupil')).toEqual(['PutRecord']);
  });

  it('parses expressions with correct precedence shape', () => {
    const prog = parse('OUTPUT 2 + 3 * 4');
    const out = prog.kind === 'Program' ? prog.body[0] : null;
    expect(out?.kind).toBe('Output');
    if (out?.kind === 'Output') {
      const e = out.values[0];
      expect(e.kind).toBe('Binary');
      if (e.kind === 'Binary') {
        expect(e.op).toBe('+');
        expect(e.right.kind).toBe('Binary');
        if (e.right.kind === 'Binary') expect(e.right.op).toBe('*');
      }
    }
  });

  it('flags assignment to a non-variable', () => {
    try {
      parse('1 + 2 ← 3');
      expect.fail();
    } catch (e) {
      expect((e as NGIBError).code).toBe('syntax');
    }
  });

  it('reports incomplete blocks with code "incomplete"', () => {
    for (const src of ['IF x THEN', 'WHILE x < 3\n  x ← x + 1', 'FOR i ← 1 TO 3\n  OUTPUT i', 'PROCEDURE Foo()\n  OUTPUT 1']) {
      try {
        parse(src);
        expect.fail(`expected incomplete for ${src}`);
      } catch (e) {
        expect((e as NGIBError).code).toBe('incomplete');
      }
    }
  });

  it('canonicalises identifiers to lower case', () => {
    const prog = parse('MyVar ← MyVar + 1');
    const a = prog.kind === 'Program' ? prog.body[0] : null;
    if (a?.kind === 'Assign') {
      expect(a.target.kind === 'Ident' && a.target.name).toBe('myvar');
    }
  });

  it('accepts date literals in assignments', () => {
    expect(kinds('Pupil1.DateOfBirth ← 02/01/2005')).toEqual(['Assign']);
  });
});
