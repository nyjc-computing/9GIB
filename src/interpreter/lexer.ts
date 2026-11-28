import { NGIBError, type Pos, type Range } from './errors';
import { ASSIGN_ARROW, CHAR_QUOTES, keywordTok, MINUS_CHARS, Tok, type Token } from './tokens';

const DATE_RE = /^\d{2}\/\d{2}\/\d{4}/;
const IDENT_START_RE = /[A-Za-z_]/;
const IDENT_CONT_RE = /[A-Za-z0-9_]/;
const DIGIT_RE = /[0-9]/;

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  const lineStarts: number[] = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }

  function posAt(offset: number): Pos {
    // Binary search for the line containing `offset`.
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { offset, line: lo + 1, col: offset - lineStarts[lo] };
  }

  function range(startOffset: number, endOffset: number): Range {
    return { start: posAt(startOffset), end: posAt(endOffset) };
  }

  function push(type: Tok, start: number, end: number, value?: string | number | boolean): void {
    tokens.push({ type, text: src.slice(start, end), value, range: range(start, end) });
  }

  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];

    // whitespace
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '\f' || c === '\v') {
      i++;
      continue;
    }

    // comment
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }

    // identifier / keyword
    if (IDENT_START_RE.test(c)) {
      const start = i;
      while (i < n && IDENT_CONT_RE.test(src[i])) i++;
      const word = src.slice(start, i);
      const kw = keywordTok(word);
      if (kw !== undefined) {
        // Keywords are canonicalised to upper case, original text kept.
        const end = i;
        tokens.push({ type: kw, text: word.toUpperCase(), range: range(start, end) });
      } else {
        push(Tok.Ident, start, i);
      }
      continue;
    }

    // number (int, real, or dd/mm/yyyy date literal)
    if (DIGIT_RE.test(c)) {
      const start = i;
      while (i < n && DIGIT_RE.test(src[i])) i++;
      const intLen = i - start;
      // date literal: exactly dd/mm/yyyy (the guide writes DATE literals unquoted)
      if (intLen === 2 && src[i] === '/' && i + 1 < n && DIGIT_RE.test(src[i + 1])) {
        const m = DATE_RE.exec(src.slice(start, start + 11));
        if (m && !DIGIT_RE.test(src[start + 10] ?? '')) {
          push(Tok.DateLit, start, start + 10);
          i = start + 10;
          continue;
        }
      }
      if (src[i] === '.') {
        if (i + 1 < n && DIGIT_RE.test(src[i + 1])) {
          i++;
          while (i < n && DIGIT_RE.test(src[i])) i++;
          push(Tok.RealLit, start, i, parseFloat(src.slice(start, i)));
          continue;
        }
        // `12.` — trailing dot is field access territory; emit int, dot handled next
        push(Tok.IntLit, start, i, parseInt(src.slice(start, i), 10));
        continue;
      }
      push(Tok.IntLit, start, i, parseInt(src.slice(start, i), 10));
      continue;
    }

    // string
    if (c === '"') {
      const start = i;
      i++;
      let closed = false;
      while (i < n) {
        if (src[i] === '"') {
          closed = true;
          break;
        }
        if (src[i] === '\n') break;
        i++;
      }
      if (!closed) {
        throw new NGIBError('lex', 'unterminated-string', 'Unterminated string literal', range(start, i + 1));
      }
      push(Tok.StringLit, start, i + 1, src.slice(start + 1, i));
      i++;
      continue;
    }

    // char literal ('x', ꞌxꞌ, ’x’ — the guide's typography uses non-ASCII apostrophes)
    if (CHAR_QUOTES.includes(c)) {
      const start = i;
      const q = c;
      i++;
      if (i >= n || src[i] === '\n' || src[i] === q) {
        throw new NGIBError(
          'lex',
          'bad-char-literal',
          'Empty character literal — a CHAR holds exactly one character',
          range(start, i + 1),
        );
      }
      const ch = src[i];
      i++;
      if (i >= n || src[i] !== q || ch === '\n') {
        throw new NGIBError(
          'lex',
          'bad-char-literal',
          ch === '\n'
            ? 'Unterminated character literal'
            : `A character literal holds exactly one character — use double quotes for strings (e.g. "${src.slice(start + 1, i + 1)}")`,
          range(start, i + 1),
        );
      }
      i++;
      push(Tok.CharLit, start, i, ch);
      continue;
    }

    // two-char operators
    if (c === '<' && src[i + 1] === '-') {
      push(Tok.Assign, i, i + 2);
      i += 2;
      continue;
    }
    if (c === '<' && src[i + 1] === '=') {
      push(Tok.Le, i, i + 2);
      i += 2;
      continue;
    }
    if (c === '>' && src[i + 1] === '=') {
      push(Tok.Ge, i, i + 2);
      i += 2;
      continue;
    }
    if (c === '<' && src[i + 1] === '>') {
      push(Tok.Ne, i, i + 2);
      i += 2;
      continue;
    }

    // single-char operators
    switch (c) {
      case ASSIGN_ARROW:
        push(Tok.Assign, i, i + 1);
        break;
      case '(':
        push(Tok.LParen, i, i + 1);
        break;
      case ')':
        push(Tok.RParen, i, i + 1);
        break;
      case '[':
        push(Tok.LBracket, i, i + 1);
        break;
      case ']':
        push(Tok.RBracket, i, i + 1);
        break;
      case ',':
        push(Tok.Comma, i, i + 1);
        break;
      case ':':
        push(Tok.Colon, i, i + 1);
        break;
      case '.':
        push(Tok.Dot, i, i + 1);
        break;
      case '^':
        push(Tok.Caret, i, i + 1);
        break;
      case '&':
        push(Tok.Amp, i, i + 1);
        break;
      case '+':
        push(Tok.Plus, i, i + 1);
        break;
      case '*':
        push(Tok.Star, i, i + 1);
        break;
      case '/':
        push(Tok.Slash, i, i + 1);
        break;
      case '=':
        push(Tok.Eq, i, i + 1);
        break;
      case '<':
        push(Tok.Lt, i, i + 1);
        break;
      case '>':
        push(Tok.Gt, i, i + 1);
        break;
      default:
        if (MINUS_CHARS.includes(c)) {
          push(Tok.Minus, i, i + 1);
          break;
        }
        throw new NGIBError('lex', 'unexpected-char', `Unexpected character ${JSON.stringify(c)}`, range(i, i + 1));
    }
    i++;
  }

  tokens.push({ type: Tok.Eof, text: '', range: range(n, n) });
  return tokens;
}

export interface LineMap {
  /** Convert a 0-based offset to {line (1-based), col (0-based)}. */
  posAt(offset: number): Pos;
}
