# 9GIB

Interpreter + REPL for **Cambridge International AS & A Level Computer Science (9618) pseudocode**, as a browser PWA.

- Spec: [2026 Pseudocode Guide for Teachers](https://www.cambridgeinternational.org/Images/697401-2026-pseudocode-guide-for-teachers.pdf)
- Live: https://nyjc-computing.github.io/9GIB/

## Features

- Full 9618 pseudocode: primitive types, arrays, records, enums, pointers, sets, `TYPE`,
  procedures/functions with `BYVAL`/`BYREF`, text + random file handling, OOP (`CLASS`,
  `INHERITS`, `SUPER`, `PROCEDURE NEW`).
- Dynamic evaluation with an optional, **feature-flagged strict checker** (lint diagnostics).
- REPL: persistent session, multi-line constructs, editor with syntax highlighting and lint.
- Debugger: call stack with execution line per frame, variable inspection, `next` / `step` /
  `continue`, breakpoints.
- Console: every output line is attributed to the source line that produced it; `INPUT`
  prompts in-console, with preloaded input support.
- Persistent virtual filesystem (IndexedDB) for `OPENFILE`-style data files.
- PWA — installable, works offline.

## Development

```sh
npm install
npm run dev       # vite dev server (served under /9GIB/)
npm test          # vitest — interpreter spec suite
npm run typecheck
npm run build
```

Deploys to GitHub Pages via Actions on push to `main`.

## Notes on semantics

The 2026 guide leaves some behaviour unspecified. Choices made (see also the interpreter docs):

- ASCII conveniences accepted: `<-` for `←`, `-`/`–`/`−` all read as minus, `'` and `ꞌ` both
  quote CHAR literals, keywords accepted in any case, `PRINT` ≈ `OUTPUT`, `ELSE IF` chains,
  `LEFT()` added to the guide's string functions. Typing `<-` in the editor or console
  autocorrects to `←` as you type (undo restores it; pasted `<-` is left alone).
- `AND`/`OR` short-circuit. `INT()` truncates toward zero. `MOD`/`DIV` follow Pascal-style
  truncated division. `enum + n` yields the successor value. After a normal `FOR` exit the
  loop variable retains `value2`. Inside methods, bare identifiers resolve to instance
  attributes unless shadowed by locals. Globals are visible inside subprograms unless shadowed.
- The language is dynamically typed at runtime; strictness (e.g. missing `DECLARE`, static
  type mismatches) is provided by individually-toggleable checks in the strict checker.
