/**
 * @vitest-environment happy-dom
 *
 * Drives CodeMirror's own copy / cut / paste / drag handlers (not just
 * the filter facets) with a minimal fake `clipboardData`.
 */
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { sensitiveValueMaskExtension } from "../../src/util/yaml-sensitive-mask.js";

const P = "••••••••";
const DOC = "wifi:\n  password: hunter2\n";

class FakeData {
  store = new Map<string, string>();
  effectAllowed = "";
  clearData(): void {
    this.store.clear();
  }
  setData(type: string, value: string): void {
    this.store.set(type, value);
  }
  getData(type: string): string {
    return this.store.get(type) ?? "";
  }
}

let view: EditorView | null = null;

function mount(reveal = false): EditorView {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc: DOC,
      extensions: [sensitiveValueMaskExtension(reveal)],
    }),
  });
  return view;
}

function fire(v: EditorView, type: string, data: FakeData): void {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: data });
  Object.defineProperty(ev, "dataTransfer", { value: data });
  v.contentDOM.dispatchEvent(ev);
}

// CodeMirror ignores copy/cut when the DOM selection is outside the editor.
function fakeSelection(v: EditorView): void {
  window.getSelection()?.collapse(v.contentDOM, 0);
}

afterEach(() => {
  view?.destroy();
  view = null;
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
  });
});
