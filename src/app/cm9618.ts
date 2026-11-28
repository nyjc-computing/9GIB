import { StreamLanguage, type StreamParser } from '@codemirror/language';
import { keywords } from '../interpreter/highlight-support';

const CHAR_QUOTE = /['\uA78C\u2019]/;

/** 9618 pseudocode highlighting via a streaming parser (no lezer grammar
 *  needed — statement structure is line/block keywords). */
const parser: StreamParser<null> = {
  name: 'ngib9618',
  startState() {
    return null;
  },
  token(stream, _state) {
    // comments
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    // strings (opening quote consumed by match)
    if (stream.match('"')) {
      while (!stream.eol()) {
        if (stream.next() === '"') break;
      }
      return 'string';
    }
    // char literals (straight and typographic apostrophes)
    if (stream.match(CHAR_QUOTE)) {
      while (!stream.eol()) {
        const ch = stream.next();
        if (ch === undefined || CHAR_QUOTE.test(ch)) break;
      }
      return 'string';
    }
    // assignment arrow (← or <-)
    if (stream.match('←') || stream.match('<-')) return 'operator';
    // dates dd/mm/yyyy
    if (stream.match(/\d{2}\/\d{2}\/\d{4}(?!\d)/)) return 'number';
    // numbers
    if (stream.match(/\d+\.\d+/) || stream.match(/\d+/)) return 'number';
    // identifiers / keywords
    if (stream.match(/[A-Za-z_][A-Za-z0-9_]*/)) {
      if (keywords.has(stream.current().toUpperCase())) return 'keyword';
      return 'variableName';
    }
    // operators & punctuation
    if (stream.match(/<=|>=|<>|[=<>+\-*\/&^(),:\[\].]/)) return 'operator';
    stream.next();
    return null;
  },
};

export const ngibLanguage = StreamLanguage.define(parser);
