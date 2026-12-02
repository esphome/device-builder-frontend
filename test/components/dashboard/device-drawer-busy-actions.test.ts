/**
 * @vitest-environment happy-dom
 *
 * While a job runs, the drawer footer's Update/Install button stays
 * clickable, reads view-progress, and emits show-progress instead of
 * update-device / install-device. Edit stays clickable too — the editor
 * is designed for mid-job use (#1196).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@home-assistant/webawesome/dist/components/icon/icon.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/tooltip/tooltip.js", () => ({}));
// Stub the drawer body; see _device-drawer.ts.
vi.mock("../../../src/components/dashboard/device-drawer-content.js", () => ({}));

import { clickCollect } from "../../_dom.js";
import { makeConfiguredDevice } from "../../_make-configured-device.js";
import { DeviceState } from "../../../src/api/types/devices.js";
import { footerAccent, mountDrawer, updateAvailableDevice } from "./_device-drawer.js";

// Pending changes on a device whose running firmware can't be vouched for.
const unvouchedPendingDevice = () =>
  makeConfiguredDevice({
    has_pending_changes: true,
    runtime_state: { active_source: "ping", deployed_identity_live: false },
  });

describe("device-drawer busy footer actions", () => {
  it("busy Update stays enabled, reads view-progress, and emits show-progress", async () => {
    const el = await mountDrawer({ busy: true, device: updateAvailableDevice() });
    const btn = footerAccent(el);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("dashboard.table_action_view_progress");
    expect(btn.title).toBe("dashboard.table_action_view_progress");
    expect(clickCollect(el, btn, ["show-progress", "update-device"])).toEqual([
      "show-progress",
    ]);
  });

  it("idle Update emits update-device", async () => {
    const el = await mountDrawer({ busy: false, device: updateAvailableDevice() });
    const btn = footerAccent(el);
    expect(btn.textContent).toContain("dashboard.drawer_update");
    expect(clickCollect(el, btn, ["show-progress", "update-device"])).toEqual([
      "update-device",
    ]);
  });

  it("pending changes on a vouched-for device offer the one-click Update", async () => {
    const el = await mountDrawer({
      busy: false,
      device: makeConfiguredDevice({
        has_pending_changes: true,
        runtime_state: { state: DeviceState.ONLINE },
      }),
    });
    const btn = footerAccent(el);
    expect(btn.textContent).toContain("dashboard.drawer_update");
    expect(btn.title).toBe("dashboard.drawer_update");
    expect(clickCollect(el, btn, ["install-device", "update-device"])).toEqual([
      "update-device",
    ]);
  });

  it("pending changes on an offline device keep Install", async () => {
    const el = await mountDrawer({
      busy: false,
      device: makeConfiguredDevice({
        has_pending_changes: true,
        runtime_state: { state: DeviceState.OFFLINE },
      }),
    });
    expect(footerAccent(el).textContent).toContain("dashboard.install");
  });

  it("idle Install emits install-device", async () => {
    const el = await mountDrawer({
      busy: false,
      device: unvouchedPendingDevice(),
    });
    const btn = footerAccent(el);
    expect(btn.textContent).toContain("dashboard.install");
    expect(clickCollect(el, btn, ["show-progress", "install-device"])).toEqual([
      "install-device",
    ]);
  });

  it("busy Install stays enabled, reads view-progress, and emits show-progress", async () => {
    const el = await mountDrawer({
      busy: true,
      device: unvouchedPendingDevice(),
    });
    const btn = footerAccent(el);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toContain("dashboard.table_action_view_progress");
    expect(btn.title).toBe("dashboard.table_action_view_progress");
    expect(clickCollect(el, btn, ["show-progress", "install-device"])).toEqual([
      "show-progress",
    ]);
    // Edit stays clickable: it only navigates, and the editor handles
    // mid-job use (#1196).
    expect(
      el.shadowRoot!.querySelector<HTMLButtonElement>(".footer .action--primary")!
        .disabled
    ).toBe(false);
  });
});
