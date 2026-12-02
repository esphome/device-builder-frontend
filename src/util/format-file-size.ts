import { activeLocale } from "../common/localize.js";
import { getNumberFormatter } from "./relative-time.js";

/**
 * Format a file size in bytes to a human-readable string in the active locale.
 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const fmt = getNumberFormatter(activeLocale(), 1, undefined, 1);
  if (bytes < 1024 * 1024) return `${fmt.format(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${fmt.format(bytes / (1024 * 1024))} MB`;
  return `${fmt.format(bytes / (1024 * 1024 * 1024))} GB`;
}
