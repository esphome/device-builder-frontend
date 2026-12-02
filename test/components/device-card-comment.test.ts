/**
 * @vitest-environment happy-dom
 *
 * The tile shows the device's ``esphome.comment`` under the filename;
 * a device without one renders no comment node.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@home-assistant/webawesome/dist/components/icon/icon.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/spinner/spinner.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/tooltip/tooltip.js", () => ({}));

import { mountDeviceCard as mount } from "./_device-card.js";

describe("device-card comment", () => {
  it("renders the comment under the configuration filename", async () => {
    const el = await mount({ comment: "Garage, behind the freezer" });
    const node = el.shadowRoot!.querySelector(".device-comment")!;
    expect(node.textContent).toContain("Garage, behind the freezer");
    expect(node.previousElementSibling?.classList.contains("device-config")).toBe(true);
    // The line is ellipsis-truncated; the native tooltip carries the full text.
    expect(node.getAttribute("title")).toBe("Garage, behind the freezer");
    // The icon is the cue that separates it from the filename line above.
    expect(node.querySelector("wa-icon")?.getAttribute("name")).toBe(
      "comment-text-outline"
    );
    // The icon is aria-hidden, so the paragraph names itself for AT; a bare
    // <p> would not expose an author label, hence role="note".
    expect(node.getAttribute("role")).toBe("note");
    // The helper's identity localizer drops params; swap one in that echoes
    // them so the comment is proven to reach the ICU key.
    (el as unknown as { _localize: unknown })._localize = (
      k: string,
      v?: Record<string, string | number>
    ) => `${k}|${v?.comment ?? ""}`;
    await el.updateComplete;
    expect(
      el.shadowRoot!.querySelector(".device-comment")!.getAttribute("aria-label")
    ).toBe("dashboard.device_comment|Garage, behind the freezer");
  });

  it("renders no comment node when the device has none", async () => {
    const el = await mount({});
    expect(el.shadowRoot!.querySelector(".device-comment")).toBeNull();
  });
});

describe("device-card load error", () => {
  it("renders the load error under the filename", async () => {
    const error = "devices/alarm.yaml uses !secret but devices/secrets.yaml is missing";
    const el = await mount({ loadError: error });
    const node = el.shadowRoot!.querySelector<HTMLElement>(".device-load-error")!;
    expect(node.textContent).toContain(error);
    expect(node.title).toBe(error);
    expect(node.getAttribute("role")).toBe("note");
  });

  it("renders no load error node when the device has none", async () => {
    const el = await mount({});
    expect(el.shadowRoot!.querySelector(".device-load-error")).toBeNull();
  });
});

describe("device-card configuration line", () => {
  it("shows a nested configuration's file name with the full path as its title", async () => {
    const el = await mount({ configuration: "devices/lights/desk.yaml" });
    const node = el.shadowRoot!.querySelector<HTMLElement>(".device-config")!;
    expect(node.textContent!.trim()).toMatch(/^desk\.yaml\s+devices\/lights$/);
    expect(node.querySelector(".config-folder")?.textContent).toBe("devices/lights");
    expect(node.title).toBe("devices/lights/desk.yaml");
  });

  it("shows a top-level configuration's file name with no folder", async () => {
    const el = await mount({ configuration: "kitchen.yaml" });
    const node = el.shadowRoot!.querySelector<HTMLElement>(".device-config")!;
    expect(node.textContent!.trim()).toBe("kitchen.yaml");
    expect(node.querySelector(".config-folder")).toBeNull();
  });
});
