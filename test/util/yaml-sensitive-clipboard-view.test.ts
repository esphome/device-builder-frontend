/**
 * @vitest-environment happy-dom
 *
 * Drives CodeMirror's own copy / cut / paste / drag handlers (not just
 * the filter facets) with a minimal fake `clipboardData`.
 */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSensitiveClipboardShadow } from "../../src/util/yaml-sensitive-clipboard-store.js";
import { sensitiveValueMaskExtension } from "../../src/util/yaml-sensitive-mask.js";

const P = "••••••••";
const DOC = "wifi:\n  password: hunter2\n";
const DOC_B = "api:\n  encryption:\n    key: abc123\n";
const TOKEN_MIME = "application/x-esphome-masked-copy";

class FakeData {
  store = new Map<string, string>();
  effectAllowed = "";
  clearData(): void {
    this.store.clear();
  }
  // Browsers treat "Text" as an alias of text/plain.
  private key = (type: string): string => (type === "Text" ? "text/plain" : type);
  setData(type: string, value: string): void {
    this.store.set(this.key(type), value);
  }
  getData(type: string): string {
    return this.store.get(this.key(type)) ?? "";
  }
}

const views: EditorView[] = [];

function mount(
  reveal = false,
  opts: { doc?: string; onUnresolved?: () => void; readOnly?: boolean } = {}
): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  const v = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc ?? DOC,
      extensions: [
        sensitiveValueMaskExtension(reveal, false, {
          onUnresolvedPlaceholder: opts.onUnresolved,
        }),
        EditorState.readOnly.of(opts.readOnly ?? false),
      ],
    }),
  });
  views.push(v);
  return v;
}

function fire(v: EditorView, type: string, data: FakeData): void {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: data });
  Object.defineProperty(ev, "dataTransfer", { value: data });
  v.contentDOM.dispatchEvent(ev);
}

/**
 * Real `drop` through CodeMirror's handler. happy-dom has no layout, so
 * `posAtCoords` is stubbed, and `focus` (which fires a selectionchange
 * that re-enters another view's update) is a no-op.
 */
function drop(v: EditorView, data: FakeData, pos: number): void {
  v.posAtCoords = (() => pos) as typeof v.posAtCoords;
  v.focus = () => {};
  fire(v, "drop", data);
}

function dragstart(v: EditorView, a: number, b: number): FakeData {
  select(v, a, b);
  const data = new FakeData();
  fire(v, "dragstart", data);
  return data;
}

function copyOf(v: EditorView, a: number, b: number): FakeData {
  fakeSelection(v);
  select(v, a, b);
  const data = new FakeData();
  fire(v, "copy", data);
  return data;
}

const pasteText = (text: string, token?: string, type = "text/plain"): FakeData => {
  const d = new FakeData();
  d.setData(type, text);
  if (token !== undefined) d.setData(TOKEN_MIME, token);
  return d;
};

// CodeMirror ignores copy/cut when the DOM selection is outside the editor.
function fakeSelection(v: EditorView): void {
  window.getSelection()?.collapse(v.contentDOM, 0);
}

afterEach(() => {
  for (const v of views.splice(0)) v.destroy();
  clearSensitiveClipboardShadow();
});

const select = (v: EditorView, a: number, b: number): void =>
  v.dispatch({ selection: EditorSelection.single(a, b) });
const hunter = DOC.indexOf("hunter2");

describe("clipboard through a real EditorView", () => {
  it("copy puts the placeholder on the clipboard, doc untouched", () => {
    const v = mount();
    fakeSelection(v);
    select(v, 0, DOC.length);
    const data = new FakeData();
    fire(v, "copy", data);
    expect(data.getData("text/plain")).toBe(`wifi:\n  password: ${P}\n`);
    expect(v.state.doc.toString()).toBe(DOC);
  });

  it("cut then paste restores the original secret", () => {
    const v = mount();
    fakeSelection(v);
    select(v, hunter, hunter + 7);
    const data = new FakeData();
    fire(v, "cut", data);
    expect(data.getData("text/plain")).toBe(P);
    expect(v.state.doc.toString()).toBe("wifi:\n  password: \n");
    fire(v, "paste", data);
    expect(v.state.doc.toString()).toBe(DOC);
  });

  it("copy is plaintext while revealed", () => {
    const v = mount(true);
    fakeSelection(v);
    select(v, hunter, hunter + 7);
    const data = new FakeData();
    fire(v, "copy", data);
    expect(data.getData("text/plain")).toBe("hunter2");
  });

  it("linewise copy is redacted and pastes back the original text", () => {
    const v = mount();
    fakeSelection(v);
    select(v, hunter, hunter);
    const data = new FakeData();
    fire(v, "copy", data);
    expect(data.getData("text/plain")).toBe(`  password: ${P}`);
    select(v, DOC.length, DOC.length);
    fire(v, "paste", data);
    expect(v.state.doc.toString()).toBe(`${DOC}  password: hunter2`);
  });

  it("dragstart writes redacted text", () => {
    const v = mount();
    select(v, hunter, hunter + 7);
    const data = new FakeData();
    const ev = new Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: data });
    v.contentDOM.dispatchEvent(ev);
    expect(data.getData("Text")).toBe(P);
    expect(data.getData(TOKEN_MIME)).not.toBe("");
  });

  it("a redacting dragstart strips browser-added formats carrying the secret", () => {
    const v = mount();
    select(v, hunter, hunter + 7);
    const data = new FakeData();
    data.setData("text/plain", "hunter2");
    data.setData("text/html", "<span>hunter2</span>");
    data.setData("text/uri-list", "http://x/?hunter2");
    fire(v, "dragstart", data);
    expect([...data.store.values()].some((x) => x.includes("hunter2"))).toBe(false);
    expect(data.getData("text/plain")).toBe(P);
    expect(data.getData("text/html")).toBe("");
    expect(data.getData("text/uri-list")).toBe("");
    expect(data.getData(TOKEN_MIME)).toMatch(/^[0-9a-f]{32}$/);
    expect(data.effectAllowed).toBe("copyMove");
  });

  it("a non-redacting dragstart leaves pre-populated formats alone", () => {
    const v = mount();
    select(v, 0, 5);
    const data = new FakeData();
    data.setData("text/html", "<span>wifi:</span>");
    fire(v, "dragstart", data);
    expect(data.getData("text/html")).toBe("<span>wifi:</span>");
    expect(data.getData("text/plain")).toBe("wifi:");
    expect(data.getData(TOKEN_MIME)).toBe("");
  });
});

describe("transfer token matching", () => {
  it("a redacting copy writes a token; one that redacts nothing writes none", () => {
    const v = mount();
    const secret = copyOf(v, hunter, hunter + 7);
    expect(secret.getData(TOKEN_MIME)).toMatch(/^[0-9a-f]{32}$/);
    const plain = copyOf(v, 0, 5);
    expect(plain.getData("text/plain")).toBe("wifi:");
    expect(plain.getData(TOKEN_MIME)).toBe("");
    // The no-op copy left the earlier record alone.
    select(v, 0, 0);
    fire(v, "paste", secret);
    expect(v.state.doc.toString()).toBe(`hunter2${DOC}`);
  });

  it("each redacting copy gets its own token", () => {
    const v = mount();
    expect(copyOf(v, hunter, hunter + 7).getData(TOKEN_MIME)).not.toBe(
      copyOf(v, hunter, hunter + 7).getData(TOKEN_MIME)
    );
  });

  it("text equality without the token inserts the placeholder and warns", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    copyOf(v, hunter, hunter + 7);
    select(v, 0, 0);
    fire(v, "paste", pasteText(P));
    expect(v.state.doc.toString()).toBe(`${P}${DOC}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("a partial run of bullets warns and is inserted unchanged", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    select(v, 0, 0);
    fire(v, "paste", pasteText("a: \u2022\u2022\u2022\u2022\n"));
    expect(v.state.doc.toString()).toBe(`a: \u2022\u2022\u2022\u2022\n${DOC}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("a paste with no bullet does not warn", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    select(v, 0, 0);
    fire(v, "paste", pasteText("plain: 1\n"));
    expect(onUnresolved).not.toHaveBeenCalled();
  });

  it("an unknown token does not restore either", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    copyOf(v, hunter, hunter + 7);
    select(v, 0, 0);
    fire(v, "paste", pasteText(P, "not-the-token"));
    expect(v.state.doc.toString()).toBe(`${P}${DOC}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("a matching token with edited text does not restore", () => {
    const v = mount();
    const copied = copyOf(v, hunter, hunter + 7);
    select(v, 0, 0);
    fire(v, "paste", pasteText(`${P}x`, copied.getData(TOKEN_MIME)));
    expect(v.state.doc.toString()).toBe(`${P}x${DOC}`);
  });

  it("a never-dropped dragstart of another secret does not change the clipboard restore", () => {
    const a = mount();
    const copied = copyOf(a, hunter, hunter + 7);
    const b = mount(false, { doc: DOC_B });
    dragstart(b, DOC_B.indexOf("abc123"), DOC_B.indexOf("abc123") + 6);
    select(a, 0, 0);
    fire(a, "paste", copied);
    expect(a.state.doc.toString()).toBe(`hunter2${DOC}`);
  });

  it("a drag token pasted, or a clipboard token dropped, does not restore", () => {
    const v = mount();
    const dragged = dragstart(v, hunter, hunter + 7);
    fire(v, "dragend", new FakeData()); // cancelled drag
    const copied = copyOf(v, hunter, hunter + 7);
    select(v, 0, 0);
    fire(v, "paste", pasteText(P, dragged.getData(TOKEN_MIME)));
    expect(v.state.doc.toString()).toBe(`${P}${DOC}`);
    drop(v, pasteText(P, copied.getData(TOKEN_MIME), "Text"), 0);
    expect(v.state.doc.toString()).toBe(`${P}${P}${DOC}`);
  });

  it("clearing the store prevents the restore", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    const copied = copyOf(v, hunter, hunter + 7);
    clearSensitiveClipboardShadow();
    select(v, 0, 0);
    fire(v, "paste", copied);
    expect(v.state.doc.toString()).toBe(`${P}${DOC}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });

  it("a stale pending redaction is not promoted by a later unrelated copy", () => {
    const v = mount();
    select(v, hunter, hunter + 7);
    // Filter runs, but no copy/cut/dragstart event follows it.
    v.state.facet(EditorView.clipboardOutputFilter)[0]("hunter2", v.state);
    const later = copyOf(v, 0, 5);
    expect(later.getData(TOKEN_MIME)).toBe("");
  });

  it("an incoming token never leaks into a later filter call", () => {
    const v = mount(false, { readOnly: true });
    const copied = copyOf(v, hunter, hunter + 7);
    // Read-only: CodeMirror returns before running the input filter.
    fire(v, "paste", copied);
    const filter = v.state.facet(EditorView.clipboardInputFilter)[0];
    expect(filter(P, v.state)).toBe(P);
  });

  it("ignores a redaction when the event carries no data transfer", () => {
    const v = mount();
    select(v, hunter, hunter + 7);
    v.state.facet(EditorView.clipboardOutputFilter)[0]("hunter2", v.state);
    v.dom.dispatchEvent(new Event("copy", { bubbles: true }));
    v.dom.dispatchEvent(new Event("paste", { bubbles: true }));
    expect(v.state.doc.toString()).toBe(DOC);
  });

  it("removes its listeners on destroy", () => {
    const v = mount();
    select(v, hunter, hunter + 7);
    v.destroy();
    v.state.facet(EditorView.clipboardOutputFilter)[0]("hunter2", v.state);
    const data = new FakeData();
    const ev = new Event("copy", { bubbles: true });
    Object.defineProperty(ev, "clipboardData", { value: data });
    v.dom.dispatchEvent(ev);
    expect(data.getData(TOKEN_MIME)).toBe("");
  });
});

describe("drag and drop through real handlers", () => {
  it("same-editor drag-move restores the credential and removes the source once", () => {
    const v = mount();
    const data = dragstart(v, hunter, hunter + 7);
    expect(data.getData("Text")).toBe(P);
    drop(v, data, DOC.length);
    expect(v.state.doc.toString()).toBe("wifi:\n  password: \nhunter2");
  });

  it("cross-editor drop inserts the original and leaves the source intact", () => {
    const src = mount();
    const dst = mount(false, { doc: "x: 1\n" });
    const data = dragstart(src, hunter, hunter + 7);
    drop(dst, data, 0);
    expect(dst.state.doc.toString()).toBe("hunter2x: 1\n");
    expect(src.state.doc.toString()).toBe(DOC);
  });

  it("a drop of text without a token inserts the placeholder and warns", () => {
    const onUnresolved = vi.fn();
    const v = mount(false, { onUnresolved });
    dragstart(v, hunter, hunter + 7);
    fire(v, "dragend", new FakeData()); // cancelled drag
    const external = new FakeData();
    external.setData("Text", P);
    drop(v, external, 0);
    expect(v.state.doc.toString()).toBe(`${P}${DOC}`);
    expect(onUnresolved).toHaveBeenCalledTimes(1);
  });
});
