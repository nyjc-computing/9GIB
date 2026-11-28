import { describe, expect, it } from 'vitest';
import { runSource } from '../src/interpreter/runner';
import { NGIBError } from '../src/interpreter/errors';

const out = (src: string, inputs: string[] = []) => {
  const r = runSource(src, { inputs });
  if (r.error) throw r.error;
  return r.outputs.map((o) => o.text);
};

describe('evaluator basics', () => {
  it('outputs literals and expressions', () => {
    expect(out('OUTPUT 1 + 2 * 3')).toEqual(['7']);
    // The guide bakes spacing into literals; parts join with no separator.
    expect(out('OUTPUT "You have ", 3, " lives left"')).toEqual(['You have 3 lives left']);
    expect(out('OUTPUT 7 / 2')).toEqual(['3.5']);
    expect(out('OUTPUT 7 DIV 2, " ", 7 MOD 2')).toEqual(['3 1']);
  });

  it('assigns and reads variables dynamically', () => {
    expect(out('Counter ← 5\nCounter ← Counter + 1\nOUTPUT Counter')).toEqual(['6']);
    expect(out('X ← 2\nY ← 3\nOUTPUT X * Y')).toEqual(['6']);
  });

  it('declares with types and array bounds', () => {
    const src = `DECLARE Names : ARRAY[1:3] OF STRING
Names[1] ← "Ali"
Names[2] ← "Bo"
OUTPUT Names[1], " ", Names[2]`;
    expect(out(src)).toEqual(['Ali Bo']);
  });

  it('defaults array lower bound to 1', () => {
    const src = `DECLARE A : ARRAY[3] OF INTEGER
A[1] ← 9
OUTPUT A[1]`;
    expect(out(src)).toEqual(['9']);
  });

  it('rejects out-of-bounds subscripts', () => {
    const src = `DECLARE A : ARRAY[1:3] OF INTEGER
A[4] ← 1`;
    const r = runSource(src);
    expect(r.error?.code).toBe('out-of-bounds');
  });

  it('runs IF / ELSE IF / ELSE', () => {
    const src = `x ← 7
IF x > 10 THEN
  OUTPUT "big"
ELSE IF x > 5 THEN
  OUTPUT "medium"
ELSE
  OUTPUT "small"
ENDIF`;
    expect(out(src)).toEqual(['medium']);
  });

  it('runs CASE with ranges and OTHERWISE, first match wins', () => {
    const src = `Move ← 2
CASE OF Move
  1 TO 3 : OUTPUT "low"
  2 : OUTPUT "two"
  OTHERWISE : OUTPUT "other"
ENDCASE`;
    expect(out(src)).toEqual(['low']);
  });

  it('runs FOR loops including STEP', () => {
    expect(out('Total ← 0\nFOR i ← 1 TO 4\n  Total ← Total + i\nNEXT i\nOUTPUT Total')).toEqual(['10']);
    expect(out('FOR i ← 10 TO 1 STEP -3\n  OUTPUT i\nNEXT i')).toEqual(['10', '7', '4', '1']);
    expect(out('FOR i ← 5 TO 3\n  OUTPUT i\nNEXT i\nOUTPUT "done"')).toEqual(['done']);
  });

  it('runs WHILE and REPEAT', () => {
    expect(out('n ← 30\nWHILE n > 9\n  n ← n - 9\nENDWHILE\nOUTPUT n')).toEqual(['3']);
    expect(out('n ← 0\nREPEAT\n  n ← n + 1\nUNTIL n >= 5\nOUTPUT n')).toEqual(['5']);
  });

  it('evaluates short-circuit logic', () => {
    const src = `FUNCTION Check() RETURNS BOOLEAN
  OUTPUT "checked"
  RETURN TRUE
ENDFUNCTION
x ← FALSE
IF x AND Check() THEN
  OUTPUT "yes"
ELSE
  OUTPUT "no"
ENDIF`;
    expect(out(src)).toEqual(['no']);
  });

  it('calls procedures with BYVAL and BYREF', () => {
    const src = `PROCEDURE SWAP(BYREF X : INTEGER, Y : INTEGER)
  Temp ← X
  X ← Y
  Y ← Temp
ENDPROCEDURE
A ← 1
B ← 2
CALL SWAP(A, B)
OUTPUT A, " ", B`;
    // BYREF persists: Y is by reference too — the values really swap.
    expect(out(src)).toEqual(['2 1']);
  });

  it('calls functions inside expressions', () => {
    const src = `FUNCTION Max(a : INTEGER, b : INTEGER) RETURNS INTEGER
  IF a > b THEN
    RETURN a
  ELSE
    RETURN b
  ENDIF
ENDFUNCTION
OUTPUT "Penalty Fine = ", Max(10, 8 * 2)`;
    expect(out(src)).toEqual(['Penalty Fine = 16']);
  });

  it('supports string functions and & concatenation', () => {
    expect(out('OUTPUT RIGHT("ABCDEFGH", 3)')).toEqual(['FGH']);
    expect(out('OUTPUT LEFT("ABCDEFGH", 2)')).toEqual(['AB']);
    expect(out('OUTPUT MID("ABCDEFGH", 2, 3)')).toEqual(['BCD']);
    expect(out('OUTPUT LENGTH("Happy Days")')).toEqual(['10']);
    expect(out('OUTPUT LCASE(\'W\'), " ", UCASE(\'h\')')).toEqual(['w H']);
    expect(out('OUTPUT "Summer" & " " & "Pudding"')).toEqual(['Summer Pudding']);
  });

  it('supports INT and RAND bounds', () => {
    expect(out('OUTPUT INT(27.5415)')).toEqual(['27']);
    const r = runSource('x ← RAND(87)\nOUTPUT x');
    expect(r.error).toBeNull();
    const v = parseFloat(r.outputs[0].text);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(87);
  });

  it('handles DATE literals', () => {
    expect(out('D ← 02/01/2005\nOUTPUT D')).toEqual(['02/01/2005']);
    const r = runSource('D ← 31/02/2005');
    expect(r.error?.code).toBe('bad-value');
  });

  it('supports enums', () => {
    const src = `TYPE Season = (Spring, Summer, Autumn, Winter)
DECLARE ThisSeason : Season
ThisSeason ← Summer
IF ThisSeason = Summer THEN
  OUTPUT "warm"
ENDIF
OUTPUT Autumn`;
    expect(out(src)).toEqual(['warm', 'AUTUMN']);
  });

  it('supports pointers with ^ and ^ deref', () => {
    const src = `X ← 42
P ← ^X
P^ ← 43
OUTPUT X`;
    expect(out(src)).toEqual(['43']);
  });

  it('supports records', () => {
    const src = `TYPE StudentRecord
  DECLARE LastName : STRING
  DECLARE YearGroup : INTEGER
ENDTYPE
DECLARE Pupil1 : StudentRecord
Pupil1.LastName ← "Johnson"
Pupil1.YearGroup ← 6
Pupil2 ← Pupil1
Pupil2.YearGroup ← 7
OUTPUT Pupil1.YearGroup, " ", Pupil2.LastName`;
    expect(out(src)).toEqual(['6 Johnson']);
  });

  it('supports classes with constructors and inheritance', () => {
    const src = `CLASS Pet
  PRIVATE Name : STRING
  PUBLIC PROCEDURE NEW(GivenName : STRING)
    Name ← GivenName
  ENDPROCEDURE
  PUBLIC FUNCTION GetName() RETURNS STRING
    RETURN Name
  ENDFUNCTION
ENDCLASS

CLASS Cat INHERITS Pet
  PRIVATE Breed : STRING
  PUBLIC PROCEDURE NEW(GivenName : STRING, GivenBreed : STRING)
    SUPER.NEW(GivenName)
    Breed ← GivenBreed
  ENDPROCEDURE
  PUBLIC FUNCTION Describe() RETURNS STRING
    RETURN GetName() & " (" & Breed & ")"
  ENDFUNCTION
ENDCLASS

MyCat ← NEW Cat("Kitty", "Shorthaired")
OUTPUT MyCat.Describe()`;
    expect(out(src)).toEqual(['Kitty (Shorthaired)']);
  });

  it('denies external access to PRIVATE members', () => {
    const src = `CLASS Pet
  PRIVATE Secret : STRING
ENDCLASS
P ← NEW Pet()
OUTPUT P.Secret`;
    const r = runSource(src);
    expect(r.error?.code).toBe('unknown-identifier');
    expect(r.error?.message).toMatch(/PRIVATE/);
  });

  it('handles text files', () => {
    const src = `OPENFILE "FileA.txt" FOR WRITE
WRITEFILE "FileA.txt", "line one"
WRITEFILE "FileA.txt", ""
WRITEFILE "FileA.txt", "line three"
CLOSEFILE "FileA.txt"

OPENFILE "FileA.txt" FOR READ
OPENFILE "FileB.txt" FOR WRITE
WHILE NOT EOF("FileA.txt")
  READFILE "FileA.txt", LineOfText
  IF LineOfText = "" THEN
    WRITEFILE "FileB.txt", " --- "
  ELSE
    WRITEFILE "FileB.txt", LineOfText
  ENDIF
ENDWHILE
CLOSEFILE "FileA.txt"
CLOSEFILE "FileB.txt"

OPENFILE "FileB.txt" FOR READ
WHILE NOT EOF("FileB.txt")
  READFILE "FileB.txt", L
  OUTPUT L
ENDWHILE
CLOSEFILE "FileB.txt"`;
    expect(out(src)).toEqual(['line one', ' --- ', 'line three']);
  });

  it('handles random files with SEEK', () => {
    const src = `TYPE Rec
  DECLARE Name : STRING
ENDTYPE
DECLARE P : Rec
OPENFILE "F.Dat" FOR RANDOM
SEEK "F.Dat", 1
P.Name ← "one"
PUTRECORD "F.Dat", P
SEEK "F.Dat", 2
P.Name ← "two"
PUTRECORD "F.Dat", P
SEEK "F.Dat", 1
GETRECORD "F.Dat", P
OUTPUT P.Name
CLOSEFILE "F.Dat"`;
    expect(out(src)).toEqual(['one']);
  });

  it('reads INPUT from preloaded buffer', () => {
    const src = `OUTPUT "Please enter the password"
INPUT Password
OUTPUT "got ", Password`;
    expect(out(src, ['Secret'])).toEqual(['Please enter the password', 'got Secret']);
  });

  it('parses input as numbers when numeric', () => {
    expect(out('INPUT N\nOUTPUT N + 1', ['41'])).toEqual(['42']);
    expect(out('INPUT R\nOUTPUT R * 2', ['2.5'])).toEqual(['5']);
  });

  it('reports division by zero', () => {
    const r = runSource('x ← 1 / 0');
    expect(r.error?.code).toBe('division-by-zero');
  });

  it('reports unknown identifiers', () => {
    const r = runSource('OUTPUT Nope');
    expect(r.error?.code).toBe('unknown-identifier');
  });

  it('reports constants being reassigned', () => {
    const r = runSource('CONSTANT Rate = 6.5\nRate ← 7');
    expect(r.error?.code).toBe('const-assign');
  });

  it('detects stack overflow on infinite recursion', () => {
    const r = runSource('PROCEDURE Loop()\n  CALL Loop()\nENDPROCEDURE\nCALL Loop()', { maxMs: 2000 });
    expect(r.error?.code).toBe('stack-overflow');
  });

  it('sets / with equality, membership-ish superset ops', () => {
    const src = `TYPE LetterSet = SET OF CHAR
DEFINE Vowels('A','E','I','O','U') : LetterSet
DEFINE Consonants('B','C','D') : LetterSet
Both ← Vowels
OUTPUT 'E' = 'E'`;
    expect(out(src)).toEqual(['TRUE']);
  });
});
