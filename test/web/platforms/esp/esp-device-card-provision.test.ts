// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

const openImprovDialog = vi.fn((..._a: unknown[]) =>
  Promise.resolve({ improv: true, provisioned: true, failed: false })
);
const reportSilentAfterInstall = vi.fn();
vi.mock("../../../../src/web/improv/open-improv-dialog.js", () => ({
  openImprovDialog: (...a: unknown[]) => openImprovDialog(...a),
  reportSilentAfterInstall: (...a: unknown[]) => reportSilentAfterInstall(...a),
  IMPROV_OPEN_DELAY_MS: 0,
}));
// sleep resolves instantly so the sequencing is deterministic in tests.
vi.mock("../../../../src/util/sleep.js", () => ({ sleep: () => Promise.resolve() }));

// Heavy child modules — only their side-effect registration matters here.
vi.mock(
  "../../../../src/web/platforms/esp/esphome-web-install-adoptable-dialog.js",
  () => ({})
);
vi.mock(
  "../../../../src/web/platforms/esp/esphome-web-install-upload-dialog.js",
  () => ({})
);
const openPortForLogs = vi.fn();
vi.mock("../../../../src/web/logs/esphome-web-logs-dialog.js", () => ({}));
vi.mock("../../../../src/web/logs/open-port-for-logs.js", () => ({
  openPortForLogs: (...a: unknown[]) => openPortForLogs(...a),
}));
vi.mock("../../../../src/web/dashboard/esphome-web-card.js", () => ({}));
vi.mock("../../../../src/util/register-icons.js", () => ({ registerMdiIcons: vi.fn() }));
vi.mock("@home-assistant/webawesome/dist/components/icon/icon.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/tooltip/tooltip.js", () => ({}));

import { expectTooltipsAnchored } from "../../../_tooltip-anchors.js";
import { ESPHomeWebEspDeviceCard } from "../../../../src/web/platforms/esp/esphome-web-esp-device-card.js";

/* eslint-disable @typescript-eslint/no-explicit-any */

const port = { id: "p" } as unknown as SerialPort;

async function mount(): Promise<ESPHomeWebEspDeviceCard> {
  const el = new ESPHomeWebEspDeviceCard();
  (el as any)._localize = (k: string) => k;
  el.port = port;
  document.body.appendChild(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("esphome-web-esp-device-card Improv hand-off", () => {
  it("closes the adoptable dialog before opening Improv", async () => {
    const el = await mount();
    (el as any)._adoptableOpen = true;

    await (el as any)._onProvisionWifi();

    // Modal closed first, then Improv opened on the same port.
    expect((el as any)._adoptableOpen).toBe(false);
    expect(openImprovDialog).toHaveBeenCalledOnce();
    expect(openImprovDialog).toHaveBeenCalledWith(
      port,
      expect.any(Function),
      expect.objectContaining({ afterReset: true, onPortReplaced: expect.any(Function) })
    );
  });

  it("skips Wi-Fi setup when a flow switch removed the card during the pause", async () => {
    const el = await mount();
    el.remove();
    await (el as any)._onProvisionWifi();
    expect(openImprovDialog).not.toHaveBeenCalled();
  });

  it("hands the post-install Improv result to the silent-device check", async () => {
    const result = { improv: false, provisioned: false, failed: true };
    openImprovDialog.mockResolvedValueOnce(result);
    const el = await mount();

    await (el as any)._onProvisionWifi();

    expect(reportSilentAfterInstall).toHaveBeenCalledWith(result, expect.any(Function));
  });

  it("leaves the manual Configure Wi-Fi action out of the silent-device check", async () => {
    const el = await mount();

    (el as any)._configureWifi();
    await Promise.resolve();

    expect(reportSilentAfterInstall).not.toHaveBeenCalled();
  });

  it("re-dispatches Improv's replacement handle as a bubbling port-replaced event", async () => {
    const el = await mount();
    const seen = vi.fn();
    document.body.addEventListener("port-replaced", (e) =>
      seen((e as CustomEvent).detail)
    );

    (el as any)._configureWifi();
    const options = openImprovDialog.mock.calls[0][2] as {
      onPortReplaced: (p: SerialPort) => void;
    };
    const fresh = { id: "fresh" } as unknown as SerialPort;
    options.onPortReplaced(fresh);

    expect(seen).toHaveBeenCalledWith(fresh);
  });

  it("opens Improv directly for the manual Configure Wi-Fi action", async () => {
    const el = await mount();

    (el as any)._configureWifi();

    expect(openImprovDialog).toHaveBeenCalledOnce();
    // No reset preceded the click: the reopen must fail fast, not wait out
    // the re-enumeration budget.
    expect(openImprovDialog.mock.calls[0][2]).toMatchObject({ afterReset: false });
  });

  it("anchors every action tooltip to a real button id", async () => {
    const el = await mount();
    expectTooltipsAnchored(el, 4);
  });
});

describe("esphome-web-esp-device-card logs", () => {
  it("releases a logs port that opened after a flow switch removed the card", async () => {
    const close = vi.fn(async () => {});
    const el = new ESPHomeWebEspDeviceCard();
    (el as any)._localize = (k: string) => k;
    el.port = { close } as unknown as SerialPort;
    document.body.appendChild(el);
    await el.updateComplete;
    let opened!: (ok: boolean) => void;
    openPortForLogs.mockImplementation(
      () => new Promise<boolean>((resolve) => (opened = resolve))
    );
    const pending = (el as any)._showLogs();
    el.remove();
    opened(true);
    await pending;
    expect(close).toHaveBeenCalledTimes(1);
    expect((el as any)._logsOpen).toBe(false);
  });
});
