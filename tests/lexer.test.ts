import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/interpreter/lexer';
import { Tok } from '../src/interpreter/tokens';
import { NGIBError } from '../src/interpreter/errors';

const types = (src: string) => tokenize(src).map((t) => t.type);
const vals = (src: string) => tokenize(src).map((t) => t.value);

describe('lexer', () => {
  it('tokenizes a simple assignment', () => {
    expect(types('Counter ← 0')).toEqual([Tok.Ident, Tok.Assign, Tok.IntLit, Tok.Eof]);
    expect(types('Counter <- 0')).toEqual([Tok.Ident, Tok.Assign, Tok.IntLit, Tok.Eof]);
    expect(vals('Counter ← 0')).toEqual([undefined, undefined, 0, undefined]);
  });

  it('is keyword-case-insensitive and canonicalises keyword text', () => {
    const ts = tokenize('if x > 1 then output x endif');
    expect(ts[0].type).toBe(Tok.KwIf);
    expect(ts[0].text).toBe('IF');
    expect(ts[5].type).toBe(Tok.KwOutput);
    expect(ts[7].type).toBe(Tok.KwEndIf);
    expect(tokenize('If X Then EndIf')[0].text).toBe('IF');
  });

  it('keeps identifiers case-preserved', () => {
    const ts = tokenize('NumberOfPlayers');
    expect(ts[0].type).toBe(Tok.Ident);
    expect(ts[0].text).toBe('NumberOfPlayers');
  });

  it('lexes int, real, string, char, boolean literals', () => {
    const ts = tokenize('5 -3 4.7 0.0 "hi there" \'A\' TRUE FALSE');
    expect(ts.map((t) => t.type)).toEqual([
      Tok.IntLit, Tok.Minus, Tok.IntLit, Tok.RealLit, Tok.RealLit,
      Tok.StringLit, Tok.CharLit, Tok.KwTrue, Tok.KwFalse, Tok.Eof,
    ]);
    expect(ts[2].value).toBe(3);
    expect(ts[3].value).toBe(4.7);
    expect(ts[4].value).toBe(0.0);
    expect(ts[5].value).toBe('hi there');
    expect(ts[6].value).toBe('A');
  });

  it('accepts typographic apostrophes for char literals', () => {
    expect(tokenize('\uA78CW\uA78C')[0].type).toBe(Tok.CharLit);
    expect(tokenize('\uA78CW\uA78C')[0].value).toBe('W');
    expect(tokenize('\u2019h\u2019')[0].value).toBe('h');
  });

  it('accepts all three minus dash variants', () => {
    expect(types('a - b')).toEqual([Tok.Ident, Tok.Minus, Tok.Ident, Tok.Eof]);
    expect(types('a \u2013 b')).toEqual([Tok.Ident, Tok.Minus, Tok.Ident, Tok.Eof]);
    expect(types('a \u2212 b')).toEqual([Tok.Ident, Tok.Minus, Tok.Ident, Tok.Eof]);
  });

  it('lexes a dd/mm/yyyy literal as DATE', () => {
    const ts = tokenize('02/01/2005');
    expect(ts[0].type).toBe(Tok.DateLit);
    expect(ts[0].text).toBe('02/01/2005');
    expect(tokenize('02/01/20055')[0].type).toBe(Tok.IntLit);
    expect(tokenize('2/3/2025')[0].type).toBe(Tok.IntLit); // not dd/mm/yyyy → expression
  });

  it('lexes operators', () => {
    expect(types('<= >= <> = < > + * / & ^ , : . [ ] ( )')).toEqual([
      Tok.Le, Tok.Ge, Tok.Ne, Tok.Eq, Tok.Lt, Tok.Gt, Tok.Plus, Tok.Star, Tok.Slash,
      Tok.Amp, Tok.Caret, Tok.Comma, Tok.Colon, Tok.Dot, Tok.LBracket, Tok.RBracket,
      Tok.LParen, Tok.RParen, Tok.Eof,
    ]);
  });

  it('skips // comments and whitespace', () => {
    const ts = tokenize('a ← 1 // trailing comment\n// full line\nb ← 2');
    expect(ts.map((t) => t.type)).toEqual([Tok.Ident, Tok.Assign, Tok.IntLit, Tok.Ident, Tok.Assign, Tok.IntLit, Tok.Eof]);
  });

  it('tracks line numbers', () => {
    const ts = tokenize('a ← 1\nb ← 2');
    expect(ts[3].range.start.line).toBe(2);
    expect(ts[3].range.start.col).toBe(0);
  });

  it('rejects unterminated strings and bad chars with positions', () => {
    try {
      tokenize('"oops');
      expect.fail();
    } catch (e) {
      const err = e as NGIBError;
      expect(err).toBeInstanceOf(NGIBError);
      expect(err.code).toBe('unterminated-string');
      expect(err.range?.start.line).toBe(1);
    }
    try {
      tokenize('a ? b');
      expect.fail();
    } catch (e) {
      expect((e as NGIBError).code).toBe('unexpected-char');
    }
    try {
      tokenize("''");
      expect.fail();
    } catch (e) {
      expect((e as NGIBError).code).toBe('bad-char-literal');
    }
  });
});
