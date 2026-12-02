/**
 * @vitest-environment happy-dom
 *
 * A masked copy from the YAML editor pastes bullets, which a password field
 * draws exactly like a real value, so pasting them warns.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@home-assistant/webawesome/dist/components/icon/icon.js", () => ({}));

const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }));
vi.mock("sonner-js", () => ({
  default: { warning: (...args: unknown[]) => toastWarning(...args) },
}));

import { mount } from "../../_dom.js";
import { ESPHomePasswordInput } from "../../../src/components/device/password-input.js";

afterEach(() => toastWarning.mockReset());

async function paste(text: string): Promise<void> {
  const el = await mount(new ESPHomePasswordInput());
  const input = el.shadowRoot!.querySelector("input")!;
  const event = new Event("paste", { bubbles: true, composed: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => (type === "text/plain" ? text : "") },
  });
  input.dispatchEvent(event);
}

describe("esphome-password-input paste", () => {
  it("warns when the pasted text holds the mask placeholder", async () => {
    await paste("••••••••");
    expect(toastWarning).toHaveBeenCalledWith("yaml_editor.masked_paste_unresolved", {
      richColors: true,
    });
  });

  it("warns on a partial bullet run", async () => {
    await paste("abc••");
    expect(toastWarning).toHaveBeenCalledTimes(1);
  });

  it("stays quiet for an ordinary value", async () => {
    await paste("hunter2");
    expect(toastWarning).not.toHaveBeenCalled();
  });
});
