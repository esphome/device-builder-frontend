import type { ESPHomeBaseDialog } from "../components/base-dialog.js";

/** Wrappers currently open, maintained by :class:`ESPHomeBaseDialog`. Backs
 *  cross-dialog navigation (``closeOpenDialogs``); dialogs not built on
 *  the wrapper don't participate. */
export const openDialogs = new Set<ESPHomeBaseDialog>();

/** Whether any wrapper-based dialog is open (an operation may be running in it). */
export function hasOpenDialog(): boolean {
  return openDialogs.size > 0;
}
