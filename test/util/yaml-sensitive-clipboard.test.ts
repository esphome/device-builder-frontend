/**
 * @vitest-environment happy-dom
 */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import {
  sensitiveValueMaskExtension,
  setRevealSensitiveEffect,
} from "../../src/util/yaml-sensitive-mask.js";

const P = "••••••••";
const DOC =
  "wifi:\n  domain: net\n  password: hunter2\napi:\n  encryption:\n    key: abc123\n";

function mk(
  doc = DOC,
  reveal = false,
  maskAll = false,
  onUnresolvedPlaceholder?: () => void
): EditorState {
  return EditorState.create({
    doc,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      sensitiveValueMaskExtension(reveal, maskAll, { onUnresolvedPlaceholder }),
    ],
  });
}
const withSel = (s: EditorState, ...r: [number, number][]): EditorState =>
  s.update({
    selection: EditorSelection.create(r.map(([a, b]) => EditorSelection.range(a, b))),
  }).state;
const out = (s: EditorState, t: string): string =>
  s.facet(EditorView.clipboardOutputFilter).reduce((x, f) => f(x, s), t);
const inp = (s: EditorState, t: string): string =>
  s.facet(EditorView.clipboardInputFilter).reduce((x, f) => f(x, s), t);
const copy = (s: EditorState): string => {
  const rs = s.selection.ranges.filter((r) => !r.empty);
  return out(s, rs.map((r) => s.sliceDoc(r.from, r.to)).join("\n"));
};
const at = (needle: string, len = needle.length): [number, number] => {
  const i = DOC.indexOf(needle);
  return [i, i + len];
};

describe("clipboard output filter", () => {
  it("redacts a fully selected masked value", () => {
    const s = withSel(mk(), at("hunter2"));
    expect(copy(s)).toBe(P);
  });

  it("replaces a partial overlap with the whole placeholder", () => {
    const [f] = at("hunter2");
    expect(copy(withSel(mk(), [f - 5, f + 2]))).toBe(`ord: ${P}`);
    expect(copy(withSel(mk(), [f + 3, f + 5]))).toBe(P);
  });

  it("keeps surrounding text and redacts several values", () => {
    const s = withSel(mk(), [0, DOC.length]);
    expect(copy(s)).toBe(
      `wifi:\n  domain: net\n  password: ${P}\napi:\n  encryption:\n    key: ${P}\n`
    );
  });

  it("handles multiple selection ranges", () => {
    const s = withSel(mk(), at("domain"), at("hunter2"));
    expect(copy(s)).toBe(`domain\n${P}`);
  });

  it("leaves a non-sensitive selection alone and records no shadow", () => {
    const s = withSel(mk(), at("net"));
    expect(copy(s)).toBe("net");
  });

  it("passes everything through when revealed", () => {
    const s = withSel(mk(DOC, true), at("hunter2"));
    expect(copy(s)).toBe("hunter2");
    const toggled = s.update({ effects: setRevealSensitiveEffect.of(false) }).state;
    expect(copy(toggled)).toBe(P);
  });

  it("redacts a linewise copy (empty selection)", () => {
    const [f] = at("hunter2");
    const s = withSel(mk(), [f, f]);
    expect(out(s, "  password: hunter2")).toBe(`  password: ${P}`);
  });

  it("linewise copy covers each distinct cursor line once", () => {
    const [f] = at("hunter2");
    const s = withSel(mk(), [f, f], [f + 1, f + 1], [0, 0]);
    expect(out(s, "wifi:\n  password: hunter2")).toBe(`wifi:\n  password: ${P}`);
  });

  it("redacts the drag path (main range only)", () => {
    const [f, t] = at("hunter2");
    // Main range is the first one; drag text is only its slice, which
    // differs from the joined copy text of both ranges.
    const s = withSel(mk(), [f, t], at("net"));
    expect(out(s, "hunter2")).toBe(P);
    const s2 = withSel(mk(), at("net"), [f, t]);
    expect(out(s2, "net")).toBe("net");
  });

  it("fails closed on text that matches no known path", () => {
    const s = withSel(mk(), at("hunter2"));
    expect(out(s, "something else hunter2")).toBe(P);
  });

  it("masks every value in the secrets editor (maskAllValues)", () => {
    const s = withSel(mk("foo: bar\nbaz: qux\n", false, true), [0, 17]);
    expect(copy(s)).toBe(`foo: ${P}\nbaz: ${P}`);
  });
});

describe("clipboard input filter (state level, no transfer token)", () => {
  it("never restores on text equality alone", () => {
    const s = withSel(mk(), [0, DOC.length]);
    const copied = copy(s);
    expect(inp(s, copied)).toBe(copied);
    expect(inp(s, copied.replace(/\n/g, "\r\n"))).toBe(copied.replace(/\n/g, "\r\n"));
  });

  it("passes unrelated text through without a warning", () => {
    const onUnresolved = vi.fn();
    const s = mk(DOC, false, false, onUnresolved);
    expect(inp(s, "other")).toBe("other");
    expect(onUnresolved).not.toHaveBeenCalled();
  });

  it("reports text that still holds the placeholder", () => {
    const onUnresolved = vi.fn();
    const s = mk(DOC, false, false, onUnresolved);
    expect(inp(s, `key: ${P}`)).toBe(`key: ${P}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("reports a partial run of the placeholder and inserts it unchanged", () => {
    const onUnresolved = vi.fn();
    const s = mk(DOC, false, false, onUnresolved);
    expect(inp(s, "key: \u2022\u2022\u2022\u2022\nother: 1")).toBe(
      "key: \u2022\u2022\u2022\u2022\nother: 1"
    );
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("tolerates a placeholder with no callback registered", () => {
    expect(inp(mk(), P)).toBe(P);
  });
});
