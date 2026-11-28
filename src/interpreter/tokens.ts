import type { Range } from './errors';

export enum Tok {
  // literals & names
  Ident = 'Ident',
  IntLit = 'IntLit',
  RealLit = 'RealLit',
  StringLit = 'StringLit',
  CharLit = 'CharLit',
  DateLit = 'DateLit',

  // structural
  LParen = '(',
  RParen = ')',
  LBracket = '[',
  RBracket = ']',
  Comma = ',',
  Colon = ':',
  Dot = '.',
  Caret = '^',
  Assign = 'Assign', // ←  or  <-
  Amp = '&',
  Plus = '+',
  Minus = '-',
  Star = '*',
  Slash = '/',
  Eq = '=',
  Ne = '<>',
  Lt = '<',
  Gt = '>',
  Le = '<=',
  Ge = '>=',
  Eof = 'Eof',

  // keywords (canonical upper case)
  KwIf = 'IF',
  KwThen = 'THEN',
  KwElse = 'ELSE',
  KwEndIf = 'ENDIF',
  KwCase = 'CASE',
  KwOf = 'OF',
  KwEndCase = 'ENDCASE',
  KwOtherwise = 'OTHERWISE',
  KwWhile = 'WHILE',
  KwEndWhile = 'ENDWHILE',
  KwRepeat = 'REPEAT',
  KwUntil = 'UNTIL',
  KwFor = 'FOR',
  KwTo = 'TO',
  KwStep = 'STEP',
  KwNext = 'NEXT',
  KwDeclare = 'DECLARE',
  KwConstant = 'CONSTANT',
  KwType = 'TYPE',
  KwEndType = 'ENDTYPE',
  KwArray = 'ARRAY',
  KwSet = 'SET',
  KwDefine = 'DEFINE',
  KwClass = 'CLASS',
  KwEndClass = 'ENDCLASS',
  KwPublic = 'PUBLIC',
  KwPrivate = 'PRIVATE',
  KwProcedure = 'PROCEDURE',
  KwEndProcedure = 'ENDPROCEDURE',
  KwFunction = 'FUNCTION',
  KwEndFunction = 'ENDFUNCTION',
  KwReturns = 'RETURNS',
  KwReturn = 'RETURN',
  KwCall = 'CALL',
  KwInherits = 'INHERITS',
  KwSuper = 'SUPER',
  KwNew = 'NEW',
  KwInput = 'INPUT',
  KwOutput = 'OUTPUT',
  KwPrint = 'PRINT', // superset: alias for OUTPUT
  KwOpenFile = 'OPENFILE',
  KwReadFile = 'READFILE',
  KwWriteFile = 'WRITEFILE',
  KwCloseFile = 'CLOSEFILE',
  KwSeek = 'SEEK',
  KwGetRecord = 'GETRECORD',
  KwPutRecord = 'PUTRECORD',
  KwRead = 'READ',
  KwWrite = 'WRITE',
  KwAppend = 'APPEND',
  KwRandom = 'RANDOM',
  KwTrue = 'TRUE',
  KwFalse = 'FALSE',
  KwAnd = 'AND',
  KwOr = 'OR',
  KwNot = 'NOT',
  KwMod = 'MOD',
  KwDiv = 'DIV',
  KwByVal = 'BYVAL',
  KwByRef = 'BYREF',
}

export interface Token {
  type: Tok;
  /** Source text as written (original casing). */
  text: string;
  /** Canonical keyword spelling for keyword tokens; literal value for literals. */
  value?: string | number | boolean;
  range: Range;
}

const KEYWORDS: Readonly<Record<string, Tok>> = buildKeywords();

function buildKeywords(): Readonly<Record<string, Tok>> {
  // Keyword enum values double as their canonical upper-case spellings.
  const values = [
    Tok.KwIf, Tok.KwThen, Tok.KwElse, Tok.KwEndIf, Tok.KwCase, Tok.KwOf, Tok.KwEndCase,
    Tok.KwOtherwise, Tok.KwWhile, Tok.KwEndWhile, Tok.KwRepeat, Tok.KwUntil, Tok.KwFor, Tok.KwTo,
    Tok.KwStep, Tok.KwNext, Tok.KwDeclare, Tok.KwConstant, Tok.KwType, Tok.KwEndType, Tok.KwArray,
    Tok.KwSet, Tok.KwDefine, Tok.KwClass, Tok.KwEndClass, Tok.KwPublic, Tok.KwPrivate,
    Tok.KwProcedure, Tok.KwEndProcedure, Tok.KwFunction, Tok.KwEndFunction, Tok.KwReturns,
    Tok.KwReturn, Tok.KwCall, Tok.KwInherits, Tok.KwSuper, Tok.KwNew, Tok.KwInput, Tok.KwOutput,
    Tok.KwOpenFile, Tok.KwReadFile, Tok.KwWriteFile, Tok.KwCloseFile, Tok.KwSeek, Tok.KwGetRecord,
    Tok.KwPutRecord, Tok.KwRead, Tok.KwWrite, Tok.KwAppend, Tok.KwRandom, Tok.KwTrue, Tok.KwFalse,
    Tok.KwAnd, Tok.KwOr, Tok.KwNot, Tok.KwMod, Tok.KwDiv, Tok.KwByVal, Tok.KwByRef,
  ];
  const map: Record<string, Tok> = {};
  for (const v of values) map[v] = v;
  // Superset conveniences.
  map['PRINT'] = Tok.KwPrint;
  return map;
}

export function keywordTok(word: string): Tok | undefined {
  return KEYWORDS[word.toUpperCase()];
}

export const ASSIGN_ARROW = '\u2190'; // ←
export const CHAR_QUOTES = ["'", '\uA78C', '\u2019']; // ' ꞌ ’
export const MINUS_CHARS = ['-', '\u2013', '\u2212']; // - – −
