/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  AVAILABLE_LOCALES,
  clearStoredLocale,
  writeStoredLocale,
} from "../../src/common/localize.js";
import { formatFileSize } from "../../src/util/format-file-size.js";

let addedDe = false;

afterEach(() => {
  clearStoredLocale();
  if (addedDe) AVAILABLE_LOCALES.splice(AVAILABLE_LOCALES.indexOf("de"), 1);
  addedDe = false;
});

describe("formatFileSize", () => {
  it("formats bytes", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1023)).toBe("1,023 B");
  });

  it("formats kilobytes with one decimal", () => {
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1536)).toBe("1.5 KB");
    expect(formatFileSize(1024 * 1024 - 1)).toBe("1,024.0 KB");
  });

  it("formats megabytes with one decimal", () => {
    expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
    expect(formatFileSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
  });

  it("formats gigabytes with one decimal", () => {
    expect(formatFileSize(1024 * 1024 * 1024 - 1)).toBe("1,024.0 MB");
    expect(formatFileSize(1024 * 1024 * 1024)).toBe("1.0 GB");
    expect(formatFileSize(4.5 * 1024 * 1024 * 1024)).toBe("4.5 GB");
  });

  it("uses the active locale's decimal separator", () => {
    if (!AVAILABLE_LOCALES.includes("de")) {
      AVAILABLE_LOCALES.push("de");
      addedDe = true;
    }
    writeStoredLocale("de");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(1023)).toBe("1.023 B");
    expect(formatFileSize(1536)).toBe("1,5 KB");
    expect(formatFileSize(224.1 * 1024 * 1024 * 1024)).toBe("224,1 GB");
    expect(formatFileSize(1862.6 * 1024 * 1024 * 1024)).toBe("1.862,6 GB");
  });
});
