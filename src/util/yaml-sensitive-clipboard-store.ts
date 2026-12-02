/**
 * Module-level slots for the YAML editor's masked-copy restore (see
 * `yaml-sensitive-clipboard.ts`). Kept apart, with no CodeMirror
 * imports, so the eagerly loaded app shell can clear them on sign-out
 * without pulling the editor into the main bundle.
 */

export interface Redaction {
  redacted: string;
  original: string;
}

export interface TransferRecord extends Redaction {
  token: string;
}

interface TransferState {
  /** The last redacting copy / cut. */
  clipboard: TransferRecord | null;
  /** The last redacting dragstart. */
  drag: TransferRecord | null;
  /** Set by the output filter, promoted (or dropped) by the event listeners. */
  pending: Redaction | null;
  /** The record the in-flight paste / drop event identified, if any. */
  incoming: TransferRecord | null;
}

export const transferState: TransferState = {
  clipboard: null,
  drag: null,
  pending: null,
  incoming: null,
};

/** Forget every stored original (call when the session ends). */
export function clearSensitiveClipboardShadow(): void {
  transferState.clipboard = null;
  transferState.drag = null;
  transferState.pending = null;
  transferState.incoming = null;
}
