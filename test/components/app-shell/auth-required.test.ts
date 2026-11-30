// @vitest-environment happy-dom
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import type { ESPHomeApp } from "../../../src/components/app-shell.js";
import { onAuthRequired } from "../../../src/components/app-shell/auth.js";
import { clearSensitiveClipboardShadow } from "../../../src/util/yaml-sensitive-clipboard-store.js";
import { sensitiveValueMaskExtension } from "../../../src/util/yaml-sensitive-mask.js";

const DOC = "wifi:\n  password: hunter2\n";
const MIME = "application/x-esphome-masked-copy";

function makeHost(): ESPHomeApp {
  return {
    _authState: "authed",
    _authError: "old",
    _rateLimitedUntil: 123,
  } as unknown as ESPHomeApp;
}

class FakeData {
  store = new Map<string, string>();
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

function fire(view: EditorView, type: string, data: FakeData): void {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: data });
  view.contentDOM.dispatchEvent(ev);
}

afterEach(() => clearSensitiveClipboardShadow());

describe("onAuthRequired", () => {
  it("returns to the login screen", () => {
    const host = makeHost();
    onAuthRequired(host);
    expect(host._authState).toBe("needs-login");
    expect(host._authError).toBeNull();
    expect(host._rateLimitedUntil).toBe(0);
  });

  it("drops the copied credential so a later sign-in cannot paste it", () => {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc: DOC,
        extensions: [sensitiveValueMaskExtension()],
      }),
    });
    const from = DOC.indexOf("hunter2");
    window.getSelection()?.collapse(view.contentDOM, 0);
    view.dispatch({ selection: EditorSelection.single(from, from + 7) });
    const data = new FakeData();
    fire(view, "copy", data);
    expect(data.getData(MIME)).not.toBe("");

    onAuthRequired(makeHost());

    view.dispatch({ selection: EditorSelection.single(0) });
    fire(view, "paste", data);
    expect(view.state.doc.toString()).toBe(`••••••••${DOC}`);
    view.destroy();
  });
});
