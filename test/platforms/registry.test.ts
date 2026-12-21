import { describe, expect, it, vi } from "vitest";

const { isWebUsbSupported } = vi.hoisted(() => ({
  isWebUsbSupported: vi.fn(() => true),
}));
vi.mock("../../src/platforms/rp2/web-usb.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isWebUsbSupported,
}));

import { english } from "../_en-json.js";
import { makeConfiguredDevice } from "../_make-configured-device.js";
import { PLATFORM_INSTALLS } from "../_platform-installs.js";
import { ESP_SERIAL_LOGS } from "../../src/platforms/esp/serial-logs.js";
import type {
  AnyBrowserInstall,
  FlasherStepView,
  PlatformSupport,
} from "../../src/platforms/platform-support.js";
import {
  installForMethod,
  installOf,
  installsFor,
  platformFor,
  PLATFORMS,
  serialLogsFor,
  serialLogsOf,
} from "../../src/platforms/registry.js";

// Every key a step detail can resolve to, with and without WebUSB.
function detailKeys(view: FlasherStepView): string[] {
  if (typeof view.detailKey === "string") return [view.detailKey];
  const keys: string[] = [];
  for (const webUsb of [true, false]) {
    isWebUsbSupported.mockReturnValue(webUsb);
    keys.push(view.detailKey());
  }
  return keys;
}

const SAMPLE_PLATFORM: Record<string, string> = {
  nrf52: "nrf52",
  rp2: "rp2040",
  rtl87xx: "rtl87xx",
  bk72xx: "bk72xx",
  ln882x: "ln882x",
};

// The chips of each split platform its flasher writes, and one it does not
// where the platform has one.
const CHIPS: Record<string, { takes: string[]; refuses?: string }> = {
  rp2: { takes: ["rp2040", "rp2350"] },
  // One flasher per chip: the three ROM downloaders speak different protocols.
  rtl87xx: { takes: ["rtl8720c", "rtl8710b", "rtl8720d"], refuses: "rtl8711am" },
  // Both protocols of the platform are written by the one flasher.
  bk72xx: { takes: ["bk7231", "bk7238", "bk7251"] },
  ln882x: { takes: ["ln882h"] },
};

// The bootloaders of each platform whose boards ship more than one, with
// one no browser flasher speaks to.
const BOOTLOADERS: Record<string, { takes: string[]; refuses: string }> = {
  nrf52: {
    takes: ["adafruit", "adafruit_nrf52_sd140_v7", "nrf", "mcuboot"],
    refuses: "unknown_bootloader",
  },
};

/** What ``installOf`` matches: a chip and a bootloader, the platform's first where it has any. */
const hardware = (
  id: string,
  mcu: string | null,
  bootloader: string | null = BOOTLOADERS[id]?.takes[0] ?? null
) => ({ mcu, bootloader });

const byId = PLATFORMS.map((p) => [p.id, p] as const);

describe("PLATFORMS", () => {
  it("has one entry per platform and per install method", () => {
    const ids = PLATFORMS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const methods = PLATFORM_INSTALLS.map((i) => i.id);
    expect(new Set(methods).size).toBe(methods.length);
  });

  it.each(byId)("%s matches its platform and not ESP", (id, platform) => {
    expect(platform.matches(SAMPLE_PLATFORM[id])).toBe(true);
    expect(platform.matches("esp32")).toBe(false);
    expect(platformFor(SAMPLE_PLATFORM[id])).toBe(platform);
    for (const install of platform.installs ?? []) {
      expect(installForMethod(install.id)).toBe(install);
    }
  });

  it.each(byId)("%s offers its install by chip and bootloader", (id, platform) => {
    const [install] = platform.installs ?? [];
    const chips = CHIPS[id];
    const bootloaders = BOOTLOADERS[id];
    // Every flasher of a platform that is more than one chip names its
    // chips, and every chip flasher of one with several bootloaders its
    // bootloaders (an updater goes through the firmware, not a bootloader).
    for (const each of platform.installs ?? []) {
      // One that tells the chip apart itself may name chips on a platform that does not.
      if (!each.writesUnknownChip)
        expect(each.chips !== undefined).toBe(chips !== undefined);
      if (!each.component) {
        expect(each.bootloaders !== undefined).toBe(bootloaders !== undefined);
      }
    }
    if (bootloaders) {
      for (const bootloader of bootloaders.takes) {
        expect(
          installOf(platform, hardware(id, null, bootloader))?.bootloaders
        ).toContain(bootloader);
      }
      expect(
        installOf(platform, hardware(id, null, bootloaders.refuses))
      ).toBeUndefined();
      // Unknown is not offered: the bootloader has to be one a flasher speaks to.
      expect(installOf(platform, hardware(id, null, null))).toBeUndefined();
    }
    if (!chips) {
      expect(installOf(platform, hardware(id, null))).toBe(install);
      expect(installOf(platform, hardware(id, "anything"))).toBe(install);
      return;
    }
    for (const chip of chips.takes)
      expect(installOf(platform, hardware(id, chip))?.chips).toContain(chip);
    if (chips.refuses) {
      expect(installOf(platform, hardware(id, chips.refuses))).toBeUndefined();
    }
    // Unknown is not offered: the chip has to be one a flasher writes.
    expect(installOf(platform, hardware(id, null))).toBeUndefined();
  });

  it("picks the flasher that writes the chip where a platform has several", () => {
    const first = { id: "first", chips: ["chip-a"] } as unknown as AnyBrowserInstall;
    const second = { id: "second", chips: ["chip-b"] } as unknown as AnyBrowserInstall;
    const platform: PlatformSupport = {
      id: "two-chips",
      matches: () => true,
      installs: [first, second],
    };
    expect(installOf(platform, { mcu: "chip-a", bootloader: null })).toBe(first);
    expect(installOf(platform, { mcu: "chip-b", bootloader: null })).toBe(second);
    expect(installOf(platform, { mcu: "chip-c", bootloader: null })).toBeUndefined();
    expect(installOf(platform, { mcu: null, bootloader: null })).toBeUndefined();
  });

  it("offers a flasher its firmware has to support only once it is loaded", () => {
    const nrf = (loaded_platforms: string[]) =>
      installsFor(
        makeConfiguredDevice({
          target_platform: "nrf52",
          bootloader: "adafruit",
          loaded_platforms,
        })
      );
    const dfu = installOf(platformFor("nrf52"), { mcu: null, bootloader: "adafruit" });
    expect(nrf([])).toEqual([dfu]);
    expect(nrf(["ota.esphome"])).toEqual([dfu]);
    expect(nrf(["ota.zephyr_mcumgr"]).map((i) => i.id)).toEqual([
      "nrf-dfu",
      "nrf-smp-ble",
      "nrf-smp-serial",
    ]);
  });

  it("offers an nRF52 the flasher of its bootloader", () => {
    const nrf = (bootloader: string | null, loaded_platforms: string[] = []) =>
      installsFor(
        makeConfiguredDevice({ target_platform: "nrf52", bootloader, loaded_platforms })
      ).map((i) => i.id);
    expect(nrf("adafruit")).toEqual(["nrf-dfu"]);
    expect(nrf("adafruit_nrf52_sd140_v6")).toEqual(["nrf-dfu"]);
    expect(nrf("nrf")).toEqual(["nrf-open-dfu"]);
    // MCUboot takes no DFU: a CMSIS-DAP debugger writes it whole, and its
    // updaters come with the firmware.
    expect(nrf("mcuboot")).toEqual(["nrf-cmsis-dap"]);
    expect(nrf("mcuboot", ["ota.zephyr_mcumgr"])).toEqual([
      "nrf-cmsis-dap",
      "nrf-smp-ble",
      "nrf-smp-serial",
    ]);
    expect(nrf(null)).toEqual([]);
  });

  it("hands off only a flasher that needs nothing from the firmware", () => {
    const updater = { id: "updater", component: "ota.x" } as unknown as AnyBrowserInstall;
    const flasher = { id: "flasher" } as unknown as AnyBrowserInstall;
    const platform: PlatformSupport = {
      id: "p",
      matches: () => true,
      installs: [updater, flasher],
    };
    expect(installOf(platform, { mcu: null, bootloader: null })).toBe(flasher);
  });

  it("offers a chip only the flashers that write it", () => {
    const rp2 = (mcu: string | null) =>
      installsFor(makeConfiguredDevice({ target_platform: "rp2", mcu }));
    expect(rp2("rp2040").map((i) => i.id)).toEqual(["rp2-uf2"]);
    expect(rp2("rp2350").map((i) => i.id)).toEqual(["rp2-uf2"]);
    expect(rp2(null)).toEqual([]);
    const rtl = (mcu: string) =>
      installsFor(makeConfiguredDevice({ target_platform: "rtl87xx", mcu })).map(
        (i) => i.id
      );
    expect(rtl("rtl8720c")).toEqual(["rtl-ambz2"]);
    expect(rtl("rtl8710b")).toEqual(["rtl-ambz"]);
    expect(rtl("rtl8720d")).toEqual(["rtl-ambd"]);
    expect(rtl("rtl8711am")).toEqual([]);
  });

  it("offers no flasher to a platform without a descriptor or with no device", () => {
    expect(
      installsFor(
        makeConfiguredDevice({
          target_platform: "esp32",
          loaded_platforms: ["ota.zephyr_mcumgr"],
        })
      )
    ).toEqual([]);
    expect(installsFor(null)).toEqual([]);
    expect(
      installOf(platformFor("esp32"), { mcu: null, bootloader: null })
    ).toBeUndefined();
  });

  it.each(byId)(
    "%s has English copy for its install method and steps",
    (_id, platform) => {
      const keys = (platform.installs ?? []).flatMap(installCopyKeys);
      for (const key of keys) {
        expect(english(key), `missing en.json key "${key}"`).toBeTruthy();
      }
    }
  );

  function installCopyKeys(install: AnyBrowserInstall): string[] {
    const keys = [
      `dashboard.install_method_${install.methodKey}`,
      `dashboard.install_method_${install.methodKey}_desc`,
      ...Object.values<FlasherStepView>(install.steps).flatMap(detailKeys),
    ];
    if (install.downloadReady) {
      keys.push(install.downloadReady.titleKey, install.downloadReady.bodyKey);
    }
    return keys;
  }

  // The behaviour each platform's logs policy must keep: the RTS pulse only
  // where the port has a reset line, the line release on the LibreTiny
  // boards, their own reset for the Pico and nRF52, and Bluetooth only on
  // nRF52.
  it.each([
    ["nrf52", { reset: "platform", releaseLinesAfterOpen: false, ble: true }],
    ["rp2", { reset: "platform", releaseLinesAfterOpen: false, ble: false }],
    ["rtl87xx", { reset: "rts-pulse", releaseLinesAfterOpen: true, ble: false }],
    ["bk72xx", { reset: "rts-pulse", releaseLinesAfterOpen: true, ble: false }],
    ["ln882x", { reset: "rts-pulse", releaseLinesAfterOpen: true, ble: false }],
  ] as const)("%s keeps its logs policy", (id, expected) => {
    const logs = PLATFORMS.find((p) => p.id === id)?.logs;
    const reset = logs?.serial?.reset;
    expect({
      reset: typeof reset === "object" ? "platform" : reset,
      releaseLinesAfterOpen: logs?.serial?.releaseLinesAfterOpen ?? false,
      ble: logs?.ble !== undefined,
    }).toEqual(expected);
  });

  it("gives ESP, which has no descriptor, the RTS pulse", () => {
    expect(serialLogsFor("esp32")).toBe(ESP_SERIAL_LOGS);
    expect(serialLogsOf(undefined)).toBe(ESP_SERIAL_LOGS);
    expect(ESP_SERIAL_LOGS).toEqual({ reset: "rts-pulse" });
  });

  it("gives a platform without serial logs no reset, not ESP's pulse", () => {
    const bleOnly: PlatformSupport = { id: "ble-only", matches: () => true, logs: {} };
    expect(serialLogsOf(bleOnly)).toEqual({});
  });

  it("covers every registered platform in the logs policy table", () => {
    expect(PLATFORMS.map((p) => p.id).sort()).toEqual([
      "bk72xx",
      "ln882x",
      "nrf52",
      "rp2",
      "rtl87xx",
    ]);
  });

  it.each(["esp32", "esp8266", null])("leaves %s to the built-in paths", (platform) => {
    expect(platformFor(platform)).toBeUndefined();
  });

  it("leaves ESP and unknown methods to the dialog", () => {
    expect(installForMethod("web-serial")).toBeUndefined();
    expect(installForMethod("carrier-pigeon")).toBeUndefined();
  });
});
