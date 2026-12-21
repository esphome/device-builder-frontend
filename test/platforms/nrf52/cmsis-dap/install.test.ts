// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { flashCmsisDap as FlashCmsisDap } from "../../../../src/platforms/nrf52/cmsis-dap/flash.js";

const mocks = vi.hoisted(() => ({
  flashCmsisDap: vi.fn<typeof FlashCmsisDap>(),
}));
vi.mock("../../../../src/platforms/nrf52/cmsis-dap/flash.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  flashCmsisDap: mocks.flashCmsisDap,
}));

import { makeConfiguredDevice } from "../../../_make-configured-device.js";
import type { ConfiguredDevice } from "../../../../src/api/types/devices.js";
import { CmsisDapFlashError } from "../../../../src/platforms/nrf52/cmsis-dap/flash.js";
import type { CmsisDapImage } from "../../../../src/platforms/nrf52/cmsis-dap/image.js";
import {
  appNeedsMcuboot,
  nrfCmsisDapInstall,
} from "../../../../src/platforms/nrf52/cmsis-dap/install.js";
import {
  installOf,
  installsFor,
  platformFor,
} from "../../../../src/platforms/registry.js";
import {
  asHost,
  bin,
  makeFlashHost,
} from "../../../components/firmware-install-dialog/_flash-host.js";

const HEX = ":0400000001020304F2\n:00000001FF\n";
// The same four bytes at 0x10000: an app linked into an MCUboot slot.
const SLOT_HEX = ":020000040001F9\n:0400000001020304F2\n:00000001FF\n";
const encode = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

const device = (over: Partial<ConfiguredDevice> = {}) =>
  makeConfiguredDevice({
    configuration: "xiao.yaml",
    name: "xiao",
    target_platform: "nrf52",
    mcu: null,
    bootloader: "mcuboot",
    loaded_platforms: [],
    ...over,
  });

function makeHost(d = device(), files = ["zephyr/zephyr.hex"], text = HEX) {
  const host = makeFlashHost(d, {
    binaries: files.map((f) => bin(f)),
    downloadBytes: encode(text),
  });
  return host;
}

const flash = (host: ReturnType<typeof makeHost>) =>
  nrfCmsisDapInstall.steps["nrf-cmsis-dap-ready"].footer!().primary.run(asHost(host));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.flashCmsisDap.mockResolvedValue(true);
});

describe("appNeedsMcuboot", () => {
  it.each([
    ["an app linked at 0", HEX, false],
    ["an app linked into an MCUboot slot", SLOT_HEX, true],
    ["a file that is not Intel HEX", "nope", false],
  ])("is right for %s", (_what, text, needs) => {
    expect(appNeedsMcuboot(text)).toBe(needs);
  });
});

describe("offering the CMSIS-DAP install", () => {
  it.each([null, "nrf54lm20", "nrf54l15"])(
    "is offered to an MCUboot build whose chip is %s, ahead of everything else",
    (mcu) => {
      const d = device({ mcu });
      expect(installsFor(d)).toContain(nrfCmsisDapInstall);
      expect(installOf(platformFor(d.target_platform), d)).toBe(nrfCmsisDapInstall);
    }
  );

  it.each(["nrf52840", "nrf52832"])(
    "is not offered to an MCUboot build on the %s",
    (mcu) => {
      expect(installsFor(device({ mcu }))).not.toContain(nrfCmsisDapInstall);
    }
  );

  it("is not offered to a build for another bootloader", () => {
    expect(installsFor(device({ bootloader: "adafruit" }))).not.toContain(
      nrfCmsisDapInstall
    );
  });

  it("is not offered where the bootloader is unknown", () => {
    expect(installsFor(device({ bootloader: null }))).not.toContain(nrfCmsisDapInstall);
  });
});

describe("CMSIS-DAP install", () => {
  it("writes the app alone when the build linked it at 0", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    expect(vi.mocked(host._api.firmwareDownloadBytes).mock.calls).toEqual([
      ["xiao.yaml", "zephyr/zephyr.hex"],
    ]);
    expect(host._step).toBe("nrf-cmsis-dap-ready");
  });

  it("takes merged.hex from an SDK that still makes it", async () => {
    const host = makeHost(device(), ["zephyr/merged.hex", "zephyr/zephyr.hex"]);
    await nrfCmsisDapInstall.start(asHost(host));
    expect(vi.mocked(host._api.firmwareDownloadBytes).mock.calls).toEqual([
      ["xiao.yaml", "zephyr/merged.hex"],
    ]);
  });

  it("writes MCUboot and the signed app when the build linked the app into a slot", async () => {
    const host = makeHost();
    const files: Record<string, string> = {
      "zephyr/zephyr.hex": SLOT_HEX,
      "mcuboot/zephyr/zephyr.hex": HEX,
      "zephyr/zephyr/zephyr.signed.hex": SLOT_HEX,
    };
    vi.mocked(host._api.firmwareDownloadBytes).mockImplementation(async (_c, file) =>
      encode(files[file])
    );
    await nrfCmsisDapInstall.start(asHost(host));

    expect(
      vi.mocked(host._api.firmwareDownloadBytes).mock.calls.map(([, f]) => f)
    ).toEqual([
      "zephyr/zephyr.hex",
      "mcuboot/zephyr/zephyr.hex",
      "zephyr/zephyr/zephyr.signed.hex",
    ]);
    expect(host._step).toBe("nrf-cmsis-dap-ready");
    expect(nrfCmsisDapInstall.image.get(asHost(host))).toMatchObject({
      segments: [{ address: 0 }, { address: 0x10000 }],
    });
  });

  it("drops a download that lands after the dialog was closed", async () => {
    const host = makeHost();
    vi.mocked(host._api.firmwareDownloadBytes).mockImplementation(async () => {
      host._open = false;
      return encode(HEX);
    });
    await nrfCmsisDapInstall.start(asHost(host));
    expect(host._step).not.toBe("nrf-cmsis-dap-ready");
    expect(nrfCmsisDapInstall.image.get(asHost(host))).toBeNull();
  });

  it("fails an image that fits no chip it writes", async () => {
    const host = makeHost(
      device(),
      ["zephyr/zephyr.hex"],
      ":020000042000DA\n:0400000001020304F2\n:00000001FF\n"
    );
    await nrfCmsisDapInstall.start(asHost(host));
    expect(host._statusMessage).toBe("firmware.cmsis_dap_bad_image");
    expect(host._errorMessage).toMatch(/outside the chip's memory/);
  });

  it("fails a build without a hex image", async () => {
    const host = makeHost(device(), ["firmware.elf"]);
    await nrfCmsisDapInstall.start(asHost(host));
    expect(host._step).toBe("error");
    expect(host._statusMessage).toBe("firmware.cmsis_dap_no_hex");
  });

  it("fails a file that is not Intel HEX", async () => {
    const host = makeHost(device(), ["zephyr/zephyr.hex"], "not hex");
    await nrfCmsisDapInstall.start(asHost(host));
    expect(host._statusMessage).toBe("firmware.cmsis_dap_bad_image");
  });

  it("fails a download that did not arrive", async () => {
    const host = makeHost();
    vi.mocked(host._api.firmwareDownloadBytes).mockRejectedValue(new Error("404"));
    await nrfCmsisDapInstall.start(asHost(host));
    expect(host._statusMessage).toBe("firmware.download_failed");
    expect(host._errorMessage).toBe("404");
  });

  it("writes the image through the probe and reports progress", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    mocks.flashCmsisDap.mockImplementation(async (_segments, hooks) => {
      hooks.onDeviceOpened?.();
      hooks.onLog?.("Halted the nRF54LM20A");
      hooks.onProgress(60);
      return true;
    });

    await flash(host);

    const image = nrfCmsisDapInstall.image.get(asHost(host)) as CmsisDapImage;
    expect(mocks.flashCmsisDap).toHaveBeenCalledWith(
      image.segments,
      expect.objectContaining({ signal: expect.any(AbortSignal), expectedMcu: null })
    );
    expect(host._log.lines).toEqual(["Halted the nRF54LM20A"]);
    expect(host._flashPercent).toBe(60);
    expect(host._step).toBe("done");
    expect(host._flashBusy).toBe(false);
    expect(host._flashAbort).toBeNull();
  });

  it("stays on the ready step when the chooser is dismissed", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    mocks.flashCmsisDap.mockResolvedValue(false);
    await flash(host);
    expect(host._step).toBe("nrf-cmsis-dap-ready");
    expect(host._flashBusy).toBe(false);
  });

  it("names a failed write", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    mocks.flashCmsisDap.mockRejectedValue(
      new CmsisDapFlashError("access-denied", new Error("Access denied."))
    );
    await flash(host);
    expect(host._step).toBe("error");
    expect(host._statusMessage).toBe("firmware.cmsis_dap_access_denied");
    expect(host._errorMessage).toBe("Access denied.");
  });

  it("asks before erasing a protected chip, then flashes with the erase allowed", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    const probe = {} as USBDevice;
    mocks.flashCmsisDap.mockRejectedValueOnce(
      new CmsisDapFlashError("protected", undefined, probe)
    );
    await flash(host);
    expect(host._step).toBe("nrf-cmsis-dap-erase");
    expect(host._statusMessage).toBe("firmware.cmsis_dap_protected_title");
    expect(mocks.flashCmsisDap).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ allowErase: false })
    );

    const erase = nrfCmsisDapInstall.steps["nrf-cmsis-dap-erase"].footer!().primary;
    expect(erase.labelKey).toBe("firmware.cmsis_dap_erase_and_flash");
    await erase.run(asHost(host));
    // The erase goes to the probe it was allowed for, not one picked again.
    expect(mocks.flashCmsisDap).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ allowErase: true, probe })
    );
    expect(host._step).toBe("done");
  });

  it("does not report into a dialog that moved on to another device", async () => {
    const host = makeHost();
    await nrfCmsisDapInstall.start(asHost(host));
    mocks.flashCmsisDap.mockImplementation(async () => {
      host._device = device({ name: "other" });
      throw new CmsisDapFlashError("flash", new Error("boom"));
    });
    await flash(host);
    expect(host._step).toBe("nrf-cmsis-dap-ready");
  });
});
