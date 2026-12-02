import { describe, expect, it } from "vitest";
import authSource from "../../src/components/app-shell/auth.ts?raw";
import {
  clearSensitiveClipboardShadow,
  transferState,
} from "../../src/util/yaml-sensitive-clipboard-store.js";
import storeSource from "../../src/util/yaml-sensitive-clipboard-store.ts?raw";

// Runtime import specifiers only: `import type` is erased and bundles nothing.
const imports = (source: string): string[] =>
  [
    ...source.replace(/import type[^;]*;/g, "").matchAll(/(?:from|import)\s+"([^"]+)"/g),
  ].map((m) => m[1]);

describe("clearSensitiveClipboardShadow", () => {
  it("drops every stored record", () => {
    const record = { token: "t", redacted: "r", original: "o" };
    transferState.clipboard = record;
    transferState.drag = record;
    transferState.pending = { redacted: "r", original: "o" };
    transferState.incoming = record;

    clearSensitiveClipboardShadow();

    expect(transferState).toEqual({
      clipboard: null,
      drag: null,
      pending: null,
      incoming: null,
    });
  });
});

// app-shell is eagerly loaded, so anything it imports lands in the main
// bundle. Keep CodeMirror out of the module it reaches.
describe("main-bundle import graph", () => {
  it("the store imports nothing, so it cannot reach CodeMirror", () => {
    expect(imports(storeSource)).toEqual([]);
  });

  it("auth.ts imports the store, not the CodeMirror clipboard module", () => {
    const specs = imports(authSource);
    expect(specs).toContain("../../util/yaml-sensitive-clipboard-store.js");
    expect(specs).not.toContain("../../util/yaml-sensitive-clipboard.js");
    expect(specs.filter((s) => s.includes("@codemirror"))).toEqual([]);
  });
});
