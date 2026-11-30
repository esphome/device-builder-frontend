/**
 * Clipboard side of the YAML editor's credential mask. The mask is
 * only visual, so without this a copy / cut / drag would put the
 * plaintext secrets on the clipboard while the user sees bullets.
 *
 * Output filter: every masked value touching the copied range is
 * replaced by the fixed `MASK_PLACEHOLDER` (fixed length, so the
 * value length does not leak).
 *
 * Input filter + shadow: pasting or dropping the exact redacted text
 * that this editor last produced restores the original, so cut/paste,
 * copy/paste and drag-move inside the dashboard keep the secret. The
 * shadow is module-level on purpose: copy from one device's YAML and
 * paste into another still works, and the editor is rebuilt on theme
 * changes.
 *
 * Linewise caveat: CodeMirror decides whether a paste is linewise
 * by comparing the text AFTER the input filter with its own record of
 * the (redacted) copied text. Restoring the original makes them differ,
 * so pasting a linewise-copied secret line inserts the line text at
 * the cursor instead of as a whole new line above it.
 */

import { type EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MASK_PLACEHOLDER } from "./yaml-sensitive-redact.js";

interface Span {
  from: number;
  to: number;
}

interface Shadow {
  redacted: string;
  original: string;
}

let shadow: Shadow | null = null;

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
  if (result !== text) shadow = { redacted: result, original: text };
  return result;
}

function inputFilter(text: string): string {
  if (shadow && text.replace(/\r\n?/g, "\n") === shadow.redacted) return shadow.original;
  return text;
}

export function sensitiveClipboardExtension(
  maskedRanges: (state: EditorState) => Span[]
): Extension {
  return [
    EditorView.clipboardOutputFilter.of((text, state) =>
      outputFilter(text, state, maskedRanges)
    ),
    EditorView.clipboardInputFilter.of(inputFilter),
  ];
}
