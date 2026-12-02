/**
 * Clipboard side of the YAML editor's credential mask. The mask is
 * only visual, so without this a copy / cut / drag would put the
 * plaintext secrets on the clipboard while the user sees bullets.
 *
 * Output filter: every masked value touching the copied range is
 * replaced by the fixed `MASK_PLACEHOLDER` (fixed length, so the
 * value length does not leak).
 *
 * Restore: the placeholder text alone identifies nothing (any secret
 * copies as the same bullets, and the user can copy bullets from
 * anywhere), so each redacting copy / cut / dragstart also writes a
 * random per-transfer token to the event's data under `TOKEN_MIME`
 * and keeps `{ token, redacted, original }` in a module-level slot
 * (one for the clipboard, one for drags). A paste / drop restores the
 * original only when its event carries the token of the matching slot
 * AND its text still equals that record's redacted text. The slots
 * are module-level on purpose: copy from one device's YAML and paste
 * into another still works, and the editor is rebuilt on theme
 * changes. They live in `yaml-sensitive-clipboard-store.ts` (no
 * CodeMirror, so the app shell can import it); its
 * `clearSensitiveClipboardShadow()` drops them (sign-out).
 *
 * Event ordering: the output filter runs inside CodeMirror's own
 * handler on `contentDOM`, which for copy then calls `clearData()`,
 * so the token is written by a bubble-phase listener on `view.dom`
 * (after CodeMirror). CodeMirror's dragstart does not clear, and the
 * browser pre-fills the drag store from the DOM (text/html would carry
 * the real secret), so for a redacting dragstart that listener clears
 * the store and rewrites only the redacted text/plain plus the token
 * (`effectAllowed` is untouched by `clearData`). Paste / drop
 * listeners are capture-phase (before CodeMirror) because the input
 * filter runs synchronously inside its handler. Text that still holds
 * a mask bullet after the restore attempt (the placeholder, or a
 * partial copy of it) is reported through `onUnresolvedPlaceholder`;
 * a real value that contains a bullet triggers a harmless warning.
 *
 * Linewise caveat: CodeMirror decides whether a paste is linewise
 * by comparing the text AFTER the input filter with its own record of
 * the (redacted) copied text. Restoring the original makes them differ,
 * so pasting a linewise-copied secret line inserts the line text at
 * the cursor instead of as a whole new line above it.
 */

import { type EditorState, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import { transferState } from "./yaml-sensitive-clipboard-store.js";
import { MASK_CHAR, MASK_PLACEHOLDER } from "./yaml-sensitive-redact.js";

interface Span {
  from: number;
  to: number;
}

const TOKEN_MIME = "application/x-esphome-masked-copy";

// getRandomValues rather than randomUUID: the latter needs a secure
// context and the dashboard is also served over plain http.
function newToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

function redactSlice(state: EditorState, piece: Span, masked: readonly Span[]): string {
  let out = "";
  let cursor = piece.from;
  for (const m of masked) {
    if (m.to <= piece.from || m.from >= piece.to) continue;
    out += state.sliceDoc(cursor, Math.max(m.from, cursor)) + MASK_PLACEHOLDER;
    cursor = Math.min(m.to, piece.to);
  }
  return out + state.sliceDoc(cursor, piece.to);
}

/** The ranges CodeMirror's `copiedRange` joins for copy / cut. */
function copyPieces(state: EditorState): Span[] {
  const pieces = state.selection.ranges.filter((r) => !r.empty);
  if (pieces.length) return pieces;
  const lines: Span[] = [];
  let upto = -1;
  for (const { from } of state.selection.ranges) {
    const line = state.doc.lineAt(from);
    if (line.number > upto) lines.push({ from: line.from, to: line.to });
    upto = line.number;
  }
  return lines;
}

function joined(state: EditorState, pieces: Span[]): string {
  return pieces.map((p) => state.sliceDoc(p.from, p.to)).join(state.lineBreak);
}

function outputFilter(
  text: string,
  state: EditorState,
  maskedRanges: (state: EditorState) => Span[]
): string {
  const masked = maskedRanges(state);
  if (!masked.length) return text;

  // Copy / cut hand over every range joined; dragstart hands over the
  // main range only. Redact whichever reconstruction matches.
  const { main } = state.selection;
  const pieces = [copyPieces(state), [{ from: main.from, to: main.to }]].find(
    (p) => joined(state, p) === text
  );
  // Fail closed: text from an unknown path never goes out unredacted.
  const result = pieces
    ? pieces.map((p) => redactSlice(state, p, masked)).join(state.lineBreak)
    : MASK_PLACEHOLDER;
  if (result !== text) transferState.pending = { redacted: result, original: text };
  return result;
}

function inputFilter(text: string, onUnresolved: (() => void) | undefined): string {
  const record = transferState.incoming;
  transferState.incoming = null;
  const restored =
    record && text.replace(/\r\n?/g, "\n") === record.redacted ? record.original : text;
  // Any single bullet, not just the full placeholder: the diff view
  // renders the placeholder as selectable text, so a partial copy of
  // it must warn too. A real value containing a bullet warns harmlessly.
  if (restored.includes(MASK_CHAR)) onUnresolved?.();
  return restored;
}

type TransferEvent = Event & {
  clipboardData?: DataTransfer | null;
  dataTransfer?: DataTransfer | null;
};

const dataOf = (e: TransferEvent): DataTransfer | null | undefined =>
  e.clipboardData ?? e.dataTransfer;

/** After CodeMirror's handler: tag a redacting copy / cut / dragstart. */
function onOutput(e: Event): void {
  const redaction = transferState.pending;
  transferState.pending = null;
  const data = dataOf(e as TransferEvent);
  if (!redaction || !data) return;
  const record = { token: newToken(), ...redaction };
  // CodeMirror's dragstart only overwrites "Text"; the browser also
  // pre-filled text/html (and maybe more) with the real secret.
  if (e.type === "dragstart") {
    data.clearData();
    data.setData("text/plain", record.redacted);
  }
  data.setData(TOKEN_MIME, record.token);
  if (e.type === "dragstart") transferState.drag = record;
  else transferState.clipboard = record;
}

/** Before CodeMirror's handler: find the record this paste / drop carries. */
function onInput(e: Event): void {
  const token = dataOf(e as TransferEvent)?.getData(TOKEN_MIME);
  const record = e.type === "drop" ? transferState.drag : transferState.clipboard;
  transferState.incoming = token && record?.token === token ? record : null;
}

const discardPending = (): void => {
  transferState.pending = null;
};
const discardIncoming = (): void => {
  transferState.incoming = null;
};

const OUTPUT_EVENTS = ["copy", "cut", "dragstart"] as const;
const INPUT_EVENTS = ["paste", "drop"] as const;

const transferPlugin = ViewPlugin.fromClass(
  class {
    constructor(private readonly view: EditorView) {
      const dom = view.dom;
      for (const t of OUTPUT_EVENTS) {
        dom.addEventListener(t, discardPending, true);
        dom.addEventListener(t, onOutput);
      }
      for (const t of INPUT_EVENTS) {
        dom.addEventListener(t, onInput, true);
        dom.addEventListener(t, discardIncoming);
      }
    }

    destroy(): void {
      const dom = this.view.dom;
      for (const t of OUTPUT_EVENTS) {
        dom.removeEventListener(t, discardPending, true);
        dom.removeEventListener(t, onOutput);
      }
      for (const t of INPUT_EVENTS) {
        dom.removeEventListener(t, onInput, true);
        dom.removeEventListener(t, discardIncoming);
      }
    }
  }
);

export function sensitiveClipboardExtension(
  maskedRanges: (state: EditorState) => Span[],
  onUnresolvedPlaceholder?: () => void
): Extension {
  return [
    EditorView.clipboardOutputFilter.of((text, state) =>
      outputFilter(text, state, maskedRanges)
    ),
    EditorView.clipboardInputFilter.of((text) =>
      inputFilter(text, onUnresolvedPlaceholder)
    ),
    transferPlugin,
  ];
}
