/** The CMSIS-DAP flash engine, loaded on demand (``loadCmsisDapEngine``). */
import type { HexSegment } from "../../../util/intel-hex.js";
import { NRF54L_CHIPS, outOfRange } from "./chips.js";
import { Dap, UsbDapTransport } from "./dap.js";
import {
  connectNrf54l,
  haltNrf54l,
  ImageOutOfRangeError,
  type Nrf54lFlashHooks,
  type Nrf54lUnlock,
  runNrf54l,
  writeNrf54l,
  WrongChipError,
} from "./nrf54l.js";
import { SwdTarget } from "./swd.js";

export { NoDapInterfaceError, ProbeInUseError } from "./dap.js";
export {
  ImageOutOfRangeError,
  NotRestartedError,
  ProtectedChipError,
  VerifyError,
  WrongChipError,
} from "./nrf54l.js";

export interface CmsisDapFlashHooks extends Nrf54lFlashHooks, Nrf54lUnlock {
  /** The device's ``mcu`` when the build names it; another chip is refused. */
  expectedMcu?: string | null;
  /** The probe is claimed and the chip halted; the write is about to start. */
  onDeviceOpened?: () => void;
  /** The caller moved on: stop before writing anything. */
  cancelled?: () => boolean;
}

/**
 * Open the probe, find which chip is behind it, write ``segments`` into it and start the
 * new firmware. False when the caller moved on before the write; the probe
 * is released either way, and a chip halted but not written runs again.
 */
export async function flashOverCmsisDap(
  usb: USBDevice,
  segments: readonly HexSegment[],
  hooks: CmsisDapFlashHooks
): Promise<boolean> {
  const log = hooks.onLog ?? (() => {});
  // A signal aborted before the listener below is added never fires it.
  const cancelled = () => hooks.signal?.aborted === true || hooks.cancelled?.() === true;
  // A build for a known chip is checked before the probe is opened, so a
  // protected chip is never erased for an image it could not take.
  const expected = NRF54L_CHIPS.find((c) => c.mcu === hooks.expectedMcu);
  const tooBig = expected && outOfRange(expected, segments);
  if (tooBig) throw new ImageOutOfRangeError(tooBig.address);
  const transport = await UsbDapTransport.open(usb);
  // Closing the device ends a transfer the abort would otherwise wait out.
  const onAbort = () => transport.abort();
  hooks.signal?.addEventListener("abort", onAbort, { once: true });
  const dap = new Dap(transport);
  try {
    const packet = await dap.readPacketSize();
    log(`Opened the CMSIS-DAP probe (${packet}-byte packets)`);
    if (cancelled()) return false;
    const target = new SwdTarget(dap);
    const chip = await connectNrf54l(target, log, { ...hooks, cancelled });
    if (!chip) return false;
    if (hooks.expectedMcu && chip.mcu !== hooks.expectedMcu) {
      throw new WrongChipError(
        `an ${chip.name}, but the firmware is built for the ${hooks.expectedMcu}`
      );
    }
    const outside = outOfRange(chip, segments);
    if (outside) throw new ImageOutOfRangeError(outside.address);
    if (cancelled()) return false;
    try {
      await haltNrf54l(target, log);
    } catch (err) {
      await runNrf54l(target, log).catch(() => {});
      throw err;
    }
    if (cancelled()) {
      // Halted, with its watchdog stopped, and nothing written: let it run what it holds.
      await runNrf54l(target, log).catch(() => {});
      return false;
    }
    hooks.onDeviceOpened?.();
    await writeNrf54l(target, chip, segments, hooks);
    await runNrf54l(target, log);
    log("Started the new firmware");
    return true;
  } finally {
    hooks.signal?.removeEventListener("abort", onAbort);
    await dap.disconnect().catch(() => {});
    await transport.close().catch(() => {});
  }
}
