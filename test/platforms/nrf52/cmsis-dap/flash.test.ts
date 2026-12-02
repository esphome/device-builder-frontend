// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../src/util/sleep.js", () => ({ sleep: () => Promise.resolve() }));

import { identityLocalize } from "../../../_dom.js";
import { NRF54L_CHIPS } from "../../../../src/platforms/nrf52/cmsis-dap/chips.js";
import {
  cmsisDapFailureCopy,
  CmsisDapFlashError,
  flashCmsisDap,
} from "../../../../src/platforms/nrf52/cmsis-dap/flash.js";
import { FakeDapTarget } from "./_fake-dap-target.js";

const SEGMENTS = [{ address: 0, data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }];

interface FakeUsbOptions {
  vendorOnly?: boolean;
  openError?: Error;
  claimError?: Error;
  /** The probe stops answering at the first command of this id. */
  hangOn?: number;
  /** The device drops off the bus at the first command of this id. */
  lostOn?: number;
}

/** A USBDevice with the CMSIS-DAP v2 interface, answering from ``target``. */
function fakeUsb(target: FakeDapTarget, opts: FakeUsbOptions = {}) {
  let pending: Promise<Uint8Array> | null = null;
  let hung = false;
  const bulk = (direction: "in" | "out", endpointNumber: number) => ({
    type: "bulk",
    direction,
    endpointNumber,
  });
  const dapAlt = {
    interfaceClass: 0xff,
    interfaceName: "CMSIS-DAP v2",
    endpoints: [bulk("out", 1), bulk("in", 2)],
  };
  const hidAlt = { interfaceClass: 0x03, interfaceName: "CMSIS-DAP v1", endpoints: [] };
  const device = {
    vendorId: 0x2886,
    productId: 0x0068,
    configuration: {
      interfaces: [
        { interfaceNumber: 0, alternates: [hidAlt] },
        ...(opts.vendorOnly === false
          ? []
          : [{ interfaceNumber: 3, alternates: [dapAlt] }]),
      ],
    },
    open: vi.fn(async () => {
      if (opts.openError) throw opts.openError;
    }),
    close: vi.fn(async () => {}),
    selectConfiguration: vi.fn(),
    claimInterface: vi.fn(async () => {
      if (opts.claimError) throw opts.claimError;
    }),
    releaseInterface: vi.fn(async () => {}),
    transferOut: vi.fn(async (_ep: number, data: Uint8Array) => {
      if (data[0] === opts.lostOn) throw new DOMException("gone", "NetworkError");
      if (data[0] === opts.hangOn) hung = true;
      pending = target.exchange(data);
      return { status: "ok", bytesWritten: data.length };
    }),
    transferIn: vi.fn(async () => {
      if (hung) return new Promise<never>(() => {});
      const bytes = await pending!;
      return { status: "ok", data: new DataView(bytes.buffer) };
    }),
  };
  return device;
}

const requestDevice = vi.fn();

beforeEach(() => {
  vi.stubGlobal("navigator", { ...navigator, usb: { requestDevice } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("flashCmsisDap", () => {
  it("writes through the picked probe's v2 interface and releases it", async () => {
    const target = new FakeDapTarget();
    const usb = fakeUsb(target);
    requestDevice.mockResolvedValue(usb);
    const opened = vi.fn();
    const lines: string[] = [];

    const flashed = await flashCmsisDap(SEGMENTS, {
      onProgress: () => {},
      onLog: (l) => lines.push(l),
      onDeviceOpened: opened,
    });

    expect(flashed).toBe(true);
    expect(requestDevice).toHaveBeenCalledWith({
      filters: [{ classCode: 0xff }],
    });
    expect(usb.claimInterface).toHaveBeenCalledWith(3);
    expect(opened).toHaveBeenCalledOnce();
    expect(target.bytes(0, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(usb.releaseInterface).toHaveBeenCalledWith(3);
    expect(usb.close).toHaveBeenCalled();
    expect(lines[0]).toBe("Picked the probe (2886:0068)");
  });

  it("is false, without opening anything, when the chooser is dismissed", async () => {
    requestDevice.mockRejectedValue(new DOMException("none", "NotFoundError"));
    expect(await flashCmsisDap(SEGMENTS, { onProgress: () => {} })).toBe(false);
  });

  it("is false, with the probe released, when the caller moved on before the write", async () => {
    const target = new FakeDapTarget();
    const usb = fakeUsb(target);
    requestDevice.mockResolvedValue(usb);
    let checks = 0;
    const flashed = await flashCmsisDap(SEGMENTS, {
      onProgress: () => {},
      cancelled: () => ++checks > 1,
    });
    expect(flashed).toBe(false);
    expect(target.bytes(0, 8)).toEqual(Array(8).fill(0xff));
    expect(usb.close).toHaveBeenCalled();
  });

  it("hands back the probe of a protected chip, and writes through a given probe", async () => {
    const target = new FakeDapTarget();
    target.locked = true;
    const usb = fakeUsb(target);
    requestDevice.mockResolvedValue(usb);
    const err = await flashCmsisDap(SEGMENTS, { onProgress: () => {} }).catch(
      (e: unknown) => e
    );
    expect((err as CmsisDapFlashError).probe).toBe(usb);

    requestDevice.mockClear();
    const flashed = await flashCmsisDap(SEGMENTS, {
      probe: (err as CmsisDapFlashError).probe,
      allowErase: true,
      onProgress: () => {},
    });
    expect(flashed).toBe(true);
    expect(requestDevice).not.toHaveBeenCalled();
  });

  it.each([
    ["a chip the build is not for", "nrf54l15", NRF54L_CHIPS[0], 0x1000, "wrong-chip"],
    ["an image the chip found cannot hold", null, NRF54L_CHIPS[1], 0x180000, "image"],
  ] as const)(
    "refuses %s without halting it",
    async (_what, expectedMcu, chip, address, kind) => {
      const target = new FakeDapTarget(chip);
      requestDevice.mockResolvedValue(fakeUsb(target));
      const segments = [{ address, data: new Uint8Array([1, 2, 3, 4]) }];
      const err = await flashCmsisDap(segments, {
        expectedMcu,
        onProgress: () => {},
      }).catch((e: unknown) => e);
      expect((err as CmsisDapFlashError).kind).toBe(kind);
      expect(target.log).not.toContain("halt");
    }
  );

  it("refuses an image too big for the build's chip before a protected chip is erased", async () => {
    const target = new FakeDapTarget(NRF54L_CHIPS[1]);
    target.locked = true;
    const usb = fakeUsb(target);
    requestDevice.mockResolvedValue(usb);
    const segments = [{ address: 0x180000, data: new Uint8Array([1, 2, 3, 4]) }];
    const err = await flashCmsisDap(segments, {
      expectedMcu: "nrf54l15",
      allowErase: true,
      onProgress: () => {},
    }).catch((e: unknown) => e);
    expect((err as CmsisDapFlashError).kind).toBe("image");
    expect(target.erased).toBe(false);
    expect(usb.open).not.toHaveBeenCalled();
  });

  it("does not erase a protected chip when the signal was aborted before the flash", async () => {
    const target = new FakeDapTarget();
    target.locked = true;
    requestDevice.mockResolvedValue(fakeUsb(target));
    const abort = new AbortController();
    abort.abort();
    const flashed = await flashCmsisDap(SEGMENTS, {
      allowErase: true,
      signal: abort.signal,
      onProgress: () => {},
    });
    expect(flashed).toBe(false);
    expect(target.erased).toBe(false);
  });

  it("writes and verifies an nRF54L15 through its own RRAM controller", async () => {
    const chip = NRF54L_CHIPS[1];
    const target = new FakeDapTarget(chip);
    requestDevice.mockResolvedValue(fakeUsb(target));
    // The last word below the L15's smaller RRAM end.
    const top = chip.rramSize - 4;
    const flashed = await flashCmsisDap(
      [...SEGMENTS, { address: top, data: new Uint8Array([9, 8, 7, 6]) }],
      { expectedMcu: "nrf54l15", onProgress: () => {} }
    );
    expect(flashed).toBe(true);
    expect(target.bytes(0, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(target.bytes(top, 4)).toEqual([9, 8, 7, 6]);
    expect(target.log).toContain("commit");
  });

  it("names an open the OS refused as access denied, not a lost device", async () => {
    requestDevice.mockResolvedValue(
      fakeUsb(new FakeDapTarget(), {
        openError: new DOMException("Access denied.", "NetworkError"),
      })
    );
    const err = await flashCmsisDap(SEGMENTS, { onProgress: () => {} }).catch(
      (e: unknown) => e
    );
    expect((err as CmsisDapFlashError).kind).toBe("access-denied");
  });

  it("closes a probe that stops answering instead of waiting on it", async () => {
    vi.useFakeTimers();
    try {
      const usb = fakeUsb(new FakeDapTarget(), { hangOn: 0x02 });
      requestDevice.mockResolvedValue(usb);
      const result = flashCmsisDap(SEGMENTS, { onProgress: () => {} }).catch(
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(20_000);
      const err = await result;
      expect(err).toBeInstanceOf(CmsisDapFlashError);
      expect(String((err as CmsisDapFlashError).cause)).toMatch(/did not answer/);
      expect(usb.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("erases a protected chip when allowed, then writes it", async () => {
    const target = new FakeDapTarget();
    target.locked = true;
    requestDevice.mockResolvedValue(fakeUsb(target));
    const onErase = vi.fn();
    const flashed = await flashCmsisDap(SEGMENTS, {
      allowErase: true,
      onErase,
      onProgress: () => {},
    });
    expect(flashed).toBe(true);
    expect(onErase).toHaveBeenCalledOnce();
    expect(target.bytes(0, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("names a failure after the erase began a failed flash, not a connect", async () => {
    const target = new FakeDapTarget();
    target.locked = true;
    // Still protected after the erase and reset.
    target.eraseKeepsLock = true;
    requestDevice.mockResolvedValue(fakeUsb(target));
    const err = await flashCmsisDap(SEGMENTS, {
      allowErase: true,
      onProgress: () => {},
    }).catch((e: unknown) => e);
    expect((err as CmsisDapFlashError).kind).toBe("flash");
  });

  it("lets a halted chip run again when the caller moved on before the write", async () => {
    const target = new FakeDapTarget();
    requestDevice.mockResolvedValue(fakeUsb(target));
    let halted = false;
    const flashed = await flashCmsisDap(SEGMENTS, {
      onProgress: () => {},
      onLog: (l) => (halted ||= l.startsWith("Halted")),
      cancelled: () => halted,
    });
    expect(flashed).toBe(false);
    expect(target.halted).toBe(false);
    expect(target.bytes(0, 8)).toEqual(Array(8).fill(0xff));
  });

  it.each([
    ["no-dap", { vendorOnly: false }, undefined],
    [
      "access-denied",
      { openError: new DOMException("Access denied.", "SecurityError") },
      undefined,
    ],
    [
      "access-denied",
      { claimError: new DOMException("Unable to claim interface.", "NetworkError") },
      undefined,
    ],
    ["wrong-chip", {}, (t: FakeDapTarget) => (t.part = 0x1234)],
    // The halt's reset request is the first; the restart's the second.
    ["not-restarted", {}, (t: FakeDapTarget) => (t.faultResetAt = 2)],
    ["flash", {}, (t: FakeDapTarget) => (t.faultRramcOff = true)],
    ["protected", {}, (t: FakeDapTarget) => (t.locked = true)],
    ["device-lost", { lostOn: 0x06 }, undefined],
  ] as const)("names a %s failure", async (kind, opts, tweak) => {
    const target = new FakeDapTarget();
    tweak?.(target);
    const usb = fakeUsb(target, opts);
    requestDevice.mockResolvedValue(usb);
    const err = await flashCmsisDap(SEGMENTS, { onProgress: () => {} }).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(CmsisDapFlashError);
    expect((err as CmsisDapFlashError).kind).toBe(kind);
  });
});

describe("cmsisDapFailureCopy", () => {
  it.each([
    ["access-denied", "firmware.cmsis_dap_access_denied"],
    ["no-dap", "firmware.cmsis_dap_no_interface"],
    ["wrong-chip", "firmware.cmsis_dap_wrong_chip"],
    ["image", "firmware.cmsis_dap_bad_image"],
    ["flash", "firmware.cmsis_dap_flash_failed"],
    ["connect", "firmware.browser_flash_connect_failed"],
  ] as const)("titles %s", (kind, title) => {
    expect(
      cmsisDapFailureCopy(new CmsisDapFlashError(kind, new Error("x")), identityLocalize)
        .title
    ).toBe(title);
  });

  it("says a lost device was lost", () => {
    expect(
      cmsisDapFailureCopy(new CmsisDapFlashError("device-lost"), identityLocalize)
    ).toEqual({
      title: "firmware.cmsis_dap_flash_failed",
      detail: "firmware.cmsis_dap_device_lost",
    });
  });
});
