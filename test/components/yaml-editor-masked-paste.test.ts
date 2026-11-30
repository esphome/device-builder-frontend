/**
 * @vitest-environment happy-dom
 *
 * Pasting text that still holds the masked placeholder (nothing restored)
 * raises a warning toast; a restored paste does not.
 */
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ESPHomeYamlEditor } from "../../src/components/yaml-editor.js";
import { clearSensitiveClipboardShadow } from "../../src/util/yaml-sensitive-clipboard-store.js";

const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }));
vi.mock("sonner-js", () => ({
  default: { warning: (...args: unknown[]) => toastWarning(...args) },
}));

const P = "••••••••";
const DOC = "wifi:\n  password: hunter2\n";
const MIME = "application/x-esphome-masked-copy";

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

async function mount(): Promise<EditorView> {
  const el = new ESPHomeYamlEditor();
  document.body.appendChild(el);
  await el.updateComplete;
  el.value = DOC;
  await el.updateComplete;
  return (el as unknown as { _view: EditorView })._view;
}

function fire(view: EditorView, type: string, data: FakeData): void {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, "clipboardData", { value: data });
  view.contentDOM.dispatchEvent(ev);
}

afterEach(() => {
  toastWarning.mockClear();
  clearSensitiveClipboardShadow();
});

describe("yaml-editor masked paste warning", () => {
  it("warns with the localized key when a placeholder is pasted unresolved", async () => {
    const view = await mount();
    const data = new FakeData();
    data.setData("text/plain", `key: ${P}`);
    fire(view, "paste", data);
    expect(view.state.doc.toString()).toContain(`key: ${P}`);
    expect(toastWarning).toHaveBeenCalledWith("yaml_editor.masked_paste_unresolved", {
      richColors: true,
    });
  });

  it("warns when only part of the placeholder is pasted", async () => {
    const view = await mount();
    const data = new FakeData();
    data.setData("text/plain", "key: \u2022\u2022\u2022\u2022");
    fire(view, "paste", data);
    expect(view.state.doc.toString()).toContain("key: \u2022\u2022\u2022\u2022");
    expect(toastWarning).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when copy/paste restores the original", async () => {
    const view = await mount();
    const from = DOC.indexOf("hunter2");
    window.getSelection()?.collapse(view.contentDOM, 0);
    view.dispatch({ selection: EditorSelection.single(from, from + 7) });
    const data = new FakeData();
    fire(view, "copy", data);
    expect(data.getData(MIME)).not.toBe("");
    view.dispatch({ selection: EditorSelection.single(0) });
    fire(view, "paste", data);
    expect(view.state.doc.toString()).toBe(`hunter2${DOC}`);
    expect(toastWarning).not.toHaveBeenCalled();
  });
});
