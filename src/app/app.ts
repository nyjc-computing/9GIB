import { EditorView, keymap, lineNumbers, drawSelection, Decoration, type DecorationSet } from '@codemirror/view';
import { EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { linter, type Diagnostic } from '@codemirror/lint';
import { ngibLanguage } from './cm9618';
import { parse } from '../interpreter/parser';
import { NGIBError } from '../interpreter/errors';
import { Runner } from '../interpreter/runner';
import { ReplSession } from '../interpreter/repl';
import { Interpreter } from '../interpreter/interpreter';
import { displayValue } from '../interpreter/values';
import { checkProgram, DEFAULT_STRICT_FLAGS, STRICT_CHECKS, type StrictFlags } from '../interpreter/checker';
import { deleteFile as dbDelete, loadAllFiles, saveFile as dbSave } from './vfs-db';

const setBreakpoints = StateEffect.define<number[]>();
const setExecLine = StateEffect.define<number | null>();

const breakpointsField = StateField.define<number[]>({
  create: () => [],
  update(lines, tr) {
    for (const e of tr.effects) if (e.is(setBreakpoints)) return e.value;
    return lines;
  },
});

const execLineField = StateField.define<number | null>({
  create: () => null,
  update(line, tr) {
    for (const e of tr.effects) if (e.is(setExecLine)) return e.value;
    return line;
  },
});

/** Bumped when strict flags change so the linter re-runs (needsRefresh hook). */
const touchLint = StateEffect.define<null>();
const lintVersionField = StateField.define<number>({
  create: () => 0,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(touchLint)) return v + 1;
    return v;
  },
});

function buildDecorations(state: EditorState): DecorationSet {
  const ranges: Array<{ from: number; deco: Decoration }> = [];
  const addLine = (lineNo: number, cls: string) => {
    if (lineNo >= 1 && lineNo <= state.doc.lines) {
      ranges.push({ from: state.doc.line(lineNo).from, deco: Decoration.line({ class: cls }) });
    }
  };
  for (const l of state.field(breakpointsField)) addLine(l, 'cm-breakpoint-line');
  const exec = state.field(execLineField);
  if (exec !== null) addLine(exec, 'cm-exec-line');
  ranges.sort((a, b) => a.from - b.from);
  return Decoration.set(ranges.map((r) => r.deco.range(r.from)), true);
}

export class App {
  private runner = new Runner();
  private session: ReplSession;
  private view!: EditorView;
  private breakpoints = new Set<number>();
  private strictFlags: StrictFlags = { ...DEFAULT_STRICT_FLAGS };
  private settingsEl: HTMLElement | null = null;

  constructor() {
    this.session = new ReplSession(this.runner);
  }

  async init(): Promise<void> {
    // Load persisted VFS into the interpreter before first use.
    try {
      this.runner.interp.files.contents = await loadAllFiles();
    } catch {
      // IndexedDB unavailable (private mode) — in-memory only.
    }

    const editorHost = document.getElementById('editor-host')!;
    this.view = new EditorView({
      parent: editorHost,
      state: EditorState.create({
        doc: DEFAULT_PROGRAM,
        extensions: this.editorExtensions(),
      }),
    });

    this.wireToolbar();
    this.wireConsole();
    this.wireSideTabs();
    this.renderFiles();
    this.renderDebugger();

    this.consoleLine('sys', '9GIB — 9618 pseudocode interpreter. Type statements below, or press Run.');
    this.syncConsoleCursor();
    // Blinking caret visible immediately on desktop; mobile waits for a tap
    // (auto-focus there can jump the viewport).
    if (!this.isMobileLayout()) this.focusConsole();
  }

  // ---- editor ------------------------------------------------------------

  private editorExtensions(): Extension[] {
    return [
      history(),
      // Typing "<" then "-" becomes "←" (undo restores "<-"; pasted "<-" is
      // untouched and also valid — the interpreter accepts both spellings).
      EditorView.inputHandler.of((view, from, to, text) => {
        if (text === '-' && from > 0 && view.state.doc.sliceString(from - 1, from) === '<') {
          view.dispatch({
            changes: { from: from - 1, to, insert: '←' },
            selection: { anchor: from },
            userEvent: 'input.type',
          });
          return true;
        }
        return false;
      }),
      // Draw selection + caret ourselves: CM's native-caret path is black and
      // invisible on the dark background.
      drawSelection(),
      EditorView.theme({
        '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid #cdd6f4' },
        '.cm-selectionBackground': { backgroundColor: 'rgba(69, 71, 90, 0.55)' },
        '&.cm-focused .cm-selectionBackground': { backgroundColor: 'rgba(88, 91, 112, 0.75)' },
      }),
      ngibLanguage,
      lineNumbers({
        // Click a line number to toggle a breakpoint.
        domEventHandlers: {
          mousedown: (view, line, event) => {
            this.toggleBreakpoint(view.state.doc.lineAt(line.from).number);
            event.preventDefault();
            return true;
          },
        },
      }),
      EditorView.lineWrapping,
      keymap.of([...defaultKeymap, ...historyKeymap]),
      breakpointsField,
      execLineField,
      // Decorations must flow through the EditorView.decorations facet to render.
      EditorView.decorations.compute([breakpointsField, execLineField], buildDecorations),
      lintVersionField,
      linter(
        (view) => this.lintSource(view),
        {
          delay: 300,
          needsRefresh: (u) =>
            u.startState.field(lintVersionField, false) !== u.state.field(lintVersionField, false),
        },
      ),
    ];
  }

  private toggleBreakpoint(line: number): void {
    if (this.breakpoints.has(line)) this.breakpoints.delete(line);
    else this.breakpoints.add(line);
    this.view.dispatch({ effects: setBreakpoints.of([...this.breakpoints]) });
  }

  private lintSource(view: EditorView): Diagnostic[] {
    const diags: Diagnostic[] = [];
    const src = view.state.doc.toString();
    let program;
    try {
      program = parse(src);
    } catch (e) {
      const err = e as NGIBError;
      if (err.code === 'incomplete') {
        // mid-typing a block — surface as info at the error position
        if (err.range) {
          diags.push({
            from: clampPos(err.range.start.offset, view.state.doc),
            to: clampPos(err.range.end.offset, view.state.doc),
            severity: 'info',
            message: err.message,
          });
        }
        return diags;
      }
      const from = err.range ? clampPos(err.range.start.offset, view.state.doc) : 0;
      const to = err.range ? clampPos(err.range.end.offset, view.state.doc) : Math.min(from + 1, view.state.doc.length);
      diags.push({ from, to, severity: 'error', message: err.message });
      return diags;
    }
    for (const d of checkProgram(program, this.strictFlags)) {
      if (!d.range) continue;
      const from = clampPos(d.range.start.offset, view.state.doc);
      const to = clampPos(Math.max(d.range.end.offset, d.range.start.offset + 1), view.state.doc);
      diags.push({
        from,
        to,
        severity: d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'info',
        message: d.hint ? `${d.message}\n${d.hint}` : d.message,
      });
    }
    return diags;
  }

  // ---- toolbar -------------------------------------------------------------

  private wireToolbar(): void {
    const $ = (id: string) => document.getElementById(id)!;
    $('btn-run').addEventListener('click', () => void this.runEditor());
    $('btn-step').addEventListener('click', () => this.control(() => this.runner.stepInto()));
    $('btn-next').addEventListener('click', () => this.control(() => this.runner.stepOver()));
    $('btn-continue').addEventListener('click', () => this.control(() => this.runner.continueExec()));
    $('btn-stop').addEventListener('click', () => {
      this.runner.requestStop();
      this.refreshAfterRun();
    });
    $('btn-files').addEventListener('click', () => this.toggleFiles());
    $('btn-files-close').addEventListener('click', () => this.toggleFiles(false));
    $('btn-file-new').addEventListener('click', () => this.newFileDialog());
    $('btn-file-upload').addEventListener('click', () => this.uploadFile());
    $('btn-strict').addEventListener('click', (ev) => this.toggleSettings(ev));

    // Load persisted strict flags
    try {
      const saved = localStorage.getItem('ngib-strict');
      if (saved) this.strictFlags = { ...this.strictFlags, ...JSON.parse(saved) };
    } catch { /* ignore */ }
    this.updateStrictButton();
  }

  private control(action: () => unknown): void {
    action();
    this.refreshAfterRun();
  }

  private async runEditor(): Promise<void> {
    await this.flushVfs();
    const src = this.view.state.doc.toString();
    let program;
    try {
      program = parse(src);
    } catch (e) {
      const err = e as NGIBError;
      this.consoleLine('err', err.describe());
      if (err.code === 'incomplete') {
        this.consoleLine('hint', 'Finish the block (or complete it in the console) before running.');
      }
      return;
    }
    // Fresh interpreter per Run — clean slate, files reloaded from storage.
    const interp = new Interpreter();
    interp.files.contents = this.runner.interp.files.contents;
    this.runner = new Runner(interp);
    this.session = new ReplSession(this.runner);
    this.runner.breakpoints = new Set(this.breakpoints);
    this.runner.start(program);
    this.refreshAfterRun();
  }

  /** Sync post-run UI: outputs → console, debugger panel, button states. */
  private refreshAfterRun(): void {
    this.hadOutputs = this.runner.outputs.length > 0;
    for (const o of this.runner.outputs) {
      this.consoleLine('out', o.text, o.line);
    }
    this.runner.outputs.length = 0;
    this.renderDebugger();
    this.updateButtons();
    if (this.runner.phase === 'error' && this.runner.lastError) {
      this.consoleLine('err', this.runner.lastError.describe());
      if (this.runner.lastError.code === 'timeout') {
        this.consoleLine('hint', 'Execution stopped: run exceeded the time budget (likely an infinite loop).');
      }
    }
    if (this.runner.phase === 'awaiting-input') {
      this.consoleLine('sys', 'Program is waiting for INPUT — type a value below.');
      this.showMobileTab('console');
    } else if (this.runner.phase === 'paused') {
      this.showMobileTab('debug');
    } else if (this.runner.phase === 'done' && this.hadOutputs) {
      this.showMobileTab('console');
    }
    if (this.runner.phase === 'done' || this.runner.phase === 'error') {
      void this.flushVfs();
    }
    this.focusConsole();
  }

  /** Whether the last run produced console output (for mobile tab switching). */
  private hadOutputs = false;

  private updateButtons(): void {
    const $ = (id: string) => document.getElementById(id) as HTMLButtonElement;
    const busy = this.runner.phase === 'running' || this.runner.phase === 'paused' || this.runner.phase === 'awaiting-input';
    $('btn-step').disabled = !busy;
    $('btn-next').disabled = !busy;
    $('btn-continue').disabled = this.runner.phase !== 'paused';
    $('btn-stop').disabled = !busy;
  }

  // ---- debugger --------------------------------------------------------------

  private renderDebugger(): void {
    const stackEl = document.getElementById('debug-stack')!;
    const varsEl = document.getElementById('debug-vars')!;
    stackEl.innerHTML = '';
    varsEl.innerHTML = '';

    const phaseEl = document.createElement('div');
    phaseEl.className = 'vars-header';
    phaseEl.textContent = `phase: ${this.runner.phase}`;
    stackEl.appendChild(phaseEl);

    const stack = this.runner.lastStack;
    if (stack && (this.runner.phase === 'paused' || this.runner.phase === 'awaiting-input')) {
      stack.forEach((f, i) => {
        const row = document.createElement('div');
        row.className = 'frame-row' + (i === 0 ? ' current' : '');
        const name = document.createElement('span');
        name.className = 'fname';
        name.textContent = f.name;
        const line = document.createElement('span');
        line.className = 'frame-line';
        line.textContent = `line ${f.range.start.line}`;
        row.appendChild(name);
        row.appendChild(line);
        row.addEventListener('click', () => this.jumpToLine(f.range.start.line));
        stackEl.appendChild(row);
      });

      // Highlight current execution line when it is in the editor document.
      const top = stack[0];
      const lineNo = top.range.start.line;
      if (lineNo >= 1 && lineNo <= this.view.state.doc.lines) {
        this.view.dispatch({ effects: setExecLine.of(lineNo) });
      }

      // Variables: innermost frame first, then globals.
      const seen = new Set<string>();
      const addVars = (title: string, env: typeof top.env) => {
        const header = document.createElement('div');
        header.className = 'vars-header';
        header.textContent = title;
        varsEl.appendChild(header);
        for (const [name, info] of env.vars) {
          if (seen.has(name) && title !== 'Globals') continue;
          seen.add(name);
          const row = document.createElement('div');
          row.className = 'var-row';
          const n = document.createElement('span');
          n.className = 'var-name';
          n.textContent = info.display;
          const v = document.createElement('span');
          v.className = 'var-value';
          let text = displayValue(info.alias ? info.alias.get() : info.value);
          if (text.length > 300) text = text.slice(0, 300) + '…';
          v.textContent = text;
          row.appendChild(n);
          row.appendChild(v);
          varsEl.appendChild(row);
        }
      };
      addVars('Locals — ' + (stack[0].name), stack[0].env);
      addVars('Globals', this.runner.interp.globals);
    } else {
      this.view.dispatch({ effects: setExecLine.of(null) });
      const empty = document.createElement('div');
      empty.className = 'var-row';
      empty.textContent = stack ? '' : 'No execution yet. Set breakpoints by clicking line numbers, then Run.';
      if (stack) empty.remove();
      varsEl.appendChild(empty);
    }
  }

  private jumpToLine(line: number): void {
    if (line < 1 || line > this.view.state.doc.lines) return;
    const l = this.view.state.doc.line(line);
    this.view.dispatch({
      selection: { anchor: l.from },
      scrollIntoView: true,
    });
    this.view.focus();
  }

  // ---- console ----------------------------------------------------------------

  /** On narrow screens the bottom pane shows Console or Debugger via tabs. */
  private wireSideTabs(): void {
    const pane = document.getElementById('side-pane')!;
    const tabConsole = document.getElementById('tab-console')!;
    const tabDebug = document.getElementById('tab-debug')!;
    const setMode = (mode: 'console' | 'debug') => {
      pane.classList.toggle('mode-console', mode === 'console');
      pane.classList.toggle('mode-debug', mode === 'debug');
      tabConsole.classList.toggle('active', mode === 'console');
      tabDebug.classList.toggle('active', mode === 'debug');
    };
    tabConsole.addEventListener('click', () => setMode('console'));
    tabDebug.addEventListener('click', () => setMode('debug'));
  }

  private isMobileLayout(): boolean {
    return window.matchMedia('(max-width: 820px)').matches;
  }

  private showMobileTab(mode: 'console' | 'debug'): void {
    if (!this.isMobileLayout()) return;
    const pane = document.getElementById('side-pane')!;
    const want = mode === 'console' ? 'mode-console' : 'mode-debug';
    if (!pane.classList.contains(want)) {
      document.getElementById(mode === 'console' ? 'tab-console' : 'tab-debug')!.click();
    }
  }

  private wireConsole(): void {
    const input = document.getElementById('console-input') as HTMLInputElement;
    const row = document.getElementById('console-input-row')!;
    input.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      const text = input.value;
      input.value = '';
      this.syncConsoleCursor();
      if (this.runner.phase === 'awaiting-input') {
        this.consoleLine('echo', `? ${text}`);
        this.runner.supplyInput(text);
        this.refreshAfterRun();
      } else {
        this.consoleLine('echo', `› ${text}`);
        this.replSubmit(text);
      }
    });
    // Blinking block cursor tracks the typing position, but only advertises
    // the console while nothing else holds focus (editor, buttons, modals).
    input.addEventListener('input', () => {
      // "<" + "-" typed at the caret becomes "←", same as in the editor.
      const v = input.value;
      const caret = input.selectionStart ?? v.length;
      if (caret >= 2 && v[caret - 2] === '<' && v[caret - 1] === '-') {
        input.value = v.slice(0, caret - 2) + '←' + v.slice(caret);
        input.setSelectionRange(caret - 1, caret - 1);
      }
      this.syncConsoleCursor();
    });
    const updateCursorVisibility = () => {
      const ae = document.activeElement;
      row.classList.toggle('focused', ae === input);
      row.classList.toggle('cursor-hidden', ae !== input && ae !== document.body);
    };
    document.addEventListener('focusin', updateCursorVisibility);
    // Blurring to a non-focusable target fires no focusin — recompute after
    // the blur settles instead.
    document.addEventListener('focusout', () => setTimeout(updateCursorVisibility, 0));
  }

  /** Position the console's block cursor right after the typed text. */
  private syncConsoleCursor(): void {
    const input = document.getElementById('console-input') as HTMLInputElement;
    const mirror = document.getElementById('console-mirror')!;
    const cursor = document.getElementById('console-cursor')!;
    mirror.textContent = input.value;
    cursor.style.left = `${mirror.offsetWidth + 1}px`;
  }

  private replSubmit(text: string): void {
    if (!text.trim()) return;
    const result = this.session.submit(text);
    for (const o of result.outputs ?? []) {
      this.consoleLine('out', o.text, o.line);
    }
    if (result.kind === 'error' && result.error) {
      this.consoleLine('err', result.error.describe());
    }
    this.renderDebugger();
    this.updateButtons();
    void this.flushVfs();
    this.focusConsole();
  }

  private consoleLine(cls: 'out' | 'err' | 'echo' | 'sys' | 'hint', text: string, sourceLine?: number): void {
    const out = document.getElementById('console-output')!;
    const row = document.createElement('div');
    row.className = `console-line ${cls}`;
    const body = document.createElement('span');
    body.className = 'body';
    body.textContent = text;
    row.appendChild(body);
    if (sourceLine !== undefined) {
      const tag = document.createElement('span');
      tag.className = 'src-tag';
      tag.textContent = `L${sourceLine}`;
      tag.title = 'Source line that produced this output';
      row.appendChild(tag);
    }
    out.appendChild(row);
    out.scrollTop = out.scrollHeight;
    while (out.childElementCount > 2000) out.firstElementChild?.remove();
  }

  private focusConsole(): void {
    const input = document.getElementById('console-input') as HTMLInputElement;
    const prompt = document.getElementById('console-prompt')!;
    if (this.runner.phase === 'awaiting-input') {
      prompt.classList.add('awaiting');
      prompt.textContent = '?';
      input.placeholder = 'INPUT value…';
    } else {
      prompt.classList.remove('awaiting');
      prompt.textContent = '›';
      input.placeholder = '';
    }
    input.focus();
  }

  // ---- strict settings -------------------------------------------------------------

  private toggleSettings(ev?: Event): void {
    ev?.stopPropagation();
    if (this.settingsEl) {
      this.settingsEl.remove();
      this.settingsEl = null;
      return;
    }
    const pop = document.createElement('div');
    pop.className = 'settings-pop';
    const master = document.createElement('label');
    const masterBox = document.createElement('input');
    masterBox.type = 'checkbox';
    masterBox.checked = Object.values(this.strictFlags).every(Boolean);
    masterBox.addEventListener('change', () => {
      for (const k of Object.keys(this.strictFlags) as Array<keyof StrictFlags>) {
        this.strictFlags[k] = masterBox.checked;
      }
      this.persistStrict();
      this.rerenderSettings(pop);
    });
    master.appendChild(masterBox);
    const masterText = document.createElement('span');
    masterText.innerHTML = '<b>Strict mode</b><br><span class="desc">turn every check on or off</span>';
    master.appendChild(masterText);
    pop.appendChild(master);
    pop.appendChild(document.createElement('hr'));

    for (const meta of STRICT_CHECKS) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = this.strictFlags[meta.key];
      box.addEventListener('change', () => {
        this.strictFlags[meta.key] = box.checked;
        this.persistStrict();
      });
      label.appendChild(box);
      const text = document.createElement('span');
      text.innerHTML = `<b>${meta.label}</b><br><span class="desc">${meta.description}</span>`;
      label.appendChild(text);
      pop.appendChild(label);
    }
    document.getElementById('topbar')!.appendChild(pop);
    this.settingsEl = pop;
    pop.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => {
      if (this.settingsEl) {
        this.settingsEl.remove();
        this.settingsEl = null;
      }
    }, { once: true });
  }

  private rerenderSettings(pop: HTMLElement): void {
    pop.remove();
    this.settingsEl = null;
    this.toggleSettings();
  }

  private persistStrict(): void {
    try {
      localStorage.setItem('ngib-strict', JSON.stringify(this.strictFlags));
    } catch { /* ignore */ }
    this.updateStrictButton();
    this.view.dispatch({ effects: touchLint.of(null) }); // re-lint with new flags
  }

  private updateStrictButton(): void {
    const btn = document.getElementById('btn-strict')!;
    const any = Object.values(this.strictFlags).some(Boolean);
    btn.classList.toggle('on', any);
    const all = Object.values(this.strictFlags).every(Boolean);
    btn.textContent = all ? '✓ Strict' : '✓ Strict (partial)';
  }

  // ---- files drawer -----------------------------------------------------------------

  private toggleFiles(show?: boolean): void {
    const drawer = document.getElementById('files-drawer')!;
    const visible = show ?? drawer.hidden;
    drawer.hidden = !visible;
    document.getElementById('btn-files')?.classList.toggle('on', visible);
    if (visible) this.renderFiles();
  }

  private renderFiles(): void {
    const list = document.getElementById('files-list')!;
    list.innerHTML = '';
    const files = [...this.runner.interp.files.contents.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    if (files.length === 0) {
      const empty = document.createElement('div');
      empty.style.color = 'var(--fg-dim)';
      empty.textContent = 'No data files yet. New, or write one with OPENFILE/WRITEFILE.';
      list.appendChild(empty);
    }
    for (const [name, file] of files) {
      const row = document.createElement('div');
      row.className = 'file-row';
      const nameEl = document.createElement('span');
      nameEl.className = 'fname2';
      nameEl.textContent = name;
      nameEl.addEventListener('click', () => this.editFileDialog(name));
      const size = document.createElement('span');
      size.className = 'fsize';
      size.textContent = `${file.lines.length} line${file.lines.length === 1 ? '' : 's'}`;
      const edit = document.createElement('button');
      edit.textContent = '✎';
      edit.title = 'Edit';
      edit.addEventListener('click', () => this.editFileDialog(name));
      const dl = document.createElement('button');
      dl.textContent = '⭳';
      dl.title = 'Download';
      dl.addEventListener('click', () => this.downloadFile(name));
      const del = document.createElement('button');
      del.textContent = '🗑';
      del.title = 'Delete';
      del.addEventListener('click', () => {
        this.runner.interp.files.contents.delete(name);
        void dbDelete(name);
        this.renderFiles();
      });
      row.append(nameEl, size, edit, dl, del);
      list.appendChild(row);
    }
  }

  private async persistOne(name: string): Promise<void> {
    const file = this.runner.interp.files.contents.get(name);
    if (file) await dbSave(name, file.lines);
  }

  private async flushVfs(): Promise<void> {
    for (const [name, file] of this.runner.interp.files.contents) {
      await dbSave(name, file.lines);
    }
    this.renderFiles();
  }

  private newFileDialog(): void {
    const modal = this.openModal('New data file');
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'myfile.txt';
    modal.body.appendChild(input);
    modal.addCancel();
    modal.addOk('Create', () => {
      const name = input.value.trim();
      if (!name) return false;
      if (!this.runner.interp.files.contents.has(name)) {
        this.runner.interp.files.contents.set(name, { lines: [] });
        void this.persistOne(name);
      }
      this.renderFiles();
      return true;
    });
    setTimeout(() => input.focus(), 0);
  }

  private editFileDialog(name: string): void {
    const file = this.runner.interp.files.contents.get(name);
    if (!file) return;
    const modal = this.openModal(name);
    const ta = document.createElement('textarea');
    ta.value = file.lines.join('\n');
    ta.spellcheck = false;
    modal.body.appendChild(ta);
    modal.addCancel();
    modal.addOk('Save', () => {
      const lines = ta.value.split('\n');
      this.runner.interp.files.contents.set(name, { lines });
      void this.persistOne(name);
      this.renderFiles();
      return true;
    });
    setTimeout(() => ta.focus(), 0);
  }

  private downloadFile(name: string): void {
    const file = this.runner.interp.files.contents.get(name);
    if (!file) return;
    const blob = new Blob([file.lines.join('\n')], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  private uploadFile(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      if (!f) return;
      const text = await f.text();
      this.runner.interp.files.contents.set(f.name, { lines: text.split('\n') });
      await this.persistOne(f.name);
      this.renderFiles();
    });
    input.click();
  }

  // ---- modal helper ---------------------------------------------------------------

  private openModal(title: string): {
    body: HTMLElement;
    addCancel(): void;
    addOk(label: string, fn: () => boolean): void;
  } {
    const root = document.getElementById('modal-root')!;
    root.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const modal = document.createElement('div');
    modal.className = 'modal';
    const h = document.createElement('h3');
    h.textContent = title;
    const body = document.createElement('div');
    body.style.display = 'flex';
    body.style.flexDirection = 'column';
    body.style.gap = '10px';
    body.style.flex = '1';
    const row = document.createElement('div');
    row.className = 'row';
    modal.append(h, body, row);
    backdrop.appendChild(modal);
    root.appendChild(backdrop);
    const close = () => { root.innerHTML = ''; };
    return {
      body,
      addCancel() {
        const b = document.createElement('button');
        b.textContent = 'Cancel';
        b.addEventListener('click', close);
        row.appendChild(b);
      },
      addOk(label, fn) {
        const b = document.createElement('button');
        b.className = 'primary-btn';
        b.textContent = label;
        b.addEventListener('click', () => {
          if (fn()) close();
        });
        row.appendChild(b);
      },
    };
  }
}

function clampPos(offset: number, doc: { length: number }): number {
  return Math.max(0, Math.min(offset, doc.length));
}

const DEFAULT_PROGRAM = `// 9618 pseudocode — press Run, or type in the console.
// Click a line number to set a breakpoint.

DECLARE Total : INTEGER
Total ← 0

FOR i ← 1 TO 5
  Total ← Total + i
NEXT i

OUTPUT "Sum 1..5 = ", Total
`;
