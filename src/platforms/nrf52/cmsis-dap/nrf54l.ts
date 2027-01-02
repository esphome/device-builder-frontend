/**
 * Writing an image into an nRF54L's RRAM through its debug port, the way
 * ESPHome's ``upload_using_cmsis_dap`` does with pyOCD: unlock a protected
 * chip by erasing it, halt the core at reset, stop the watchdog, write the
 * image through the RRAM controller's write buffer, read it back, and start
 * it. Part of the on-demand engine chunk.
 */
import { formatAddress } from "../../../util/flash-log.js";
import { hexImageSize, type HexSegment } from "../../../util/intel-hex.js";
import { sleep } from "../../../util/sleep.js";
import { type Nrf54lChip, nrf54lChipByPart, outOfRange } from "./chips.js";
import { DapTransferError } from "./dap.js";
import { AP_IDR, type SwdTarget } from "./swd.js";

const AHB_AP = 0;
const CTRL_AP = 2;
const CTRL_AP_IDR = 0x32880000;
const CTRL_AP_RESET = 0x000;
const CTRL_AP_ERASEALL = 0x004;
const CTRL_AP_ERASEALLSTATUS = 0x008;
const ERASEALL_READYTORESET = 0x1;
const ERASEALL_ERROR = 0x3;
const CSW_DEVICEEN = 0x40;
const ERASE_TIMEOUT_MS = 30_000;

const FICR_INFO_PART = 0x00ffc31c;

const DHCSR = 0xe000edf0;
const DEMCR = 0xe000edfc;
const AIRCR = 0xe000ed0c;
const DBGKEY = 0xa05f0000;
const C_DEBUGEN = 1 << 0;
const C_HALT = 1 << 1;
const S_HALT = 1 << 17;
const VC_CORERESET = 1 << 0;
const AIRCR_SYSRESETREQ = 0x05fa0004;
const HALT_TIMEOUT_MS = 1000;

// The watchdog keeps counting while the core is halted, unless the firmware
// paused it for the debugger, and would reset the chip mid-write. ESPHome's
// pyOCD script stops it the same way.
const WDT31 = 0x50109000;
const WDT_TASKS_STOP = 0x004;
const WDT_TSEN = 0x520;
const WDT_TSEN_KEY = 0x6e524635;

const RRAMC_TASKS_COMMITWRITEBUF = 0x008;
const RRAMC_READY = 0x400;
const RRAMC_CONFIG = 0x500;
// Writes enabled through the 32-line write buffer: unbuffered writes fault
// on the nRF54LM20A (pyocd/pyOCD#2016).
const RRAMC_CONFIG_WRITE = 0x2001;
const RRAMC_READY_TIMEOUT_MS = 1000;

export interface Nrf54lFlashHooks {
  onProgress: (percent: number) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

/** Not an nRF54L, or one of the family the flasher does not know. */
export class WrongChipError extends Error {
  constructor(readonly found: string) {
    super(`The probe is connected to ${found}`);
    this.name = "WrongChipError";
  }
}

/** A register did not reach the value awaited in time. */
class PollTimeoutError extends Error {
  constructor(what: string) {
    super(`Timed out waiting for ${what}`);
    this.name = "PollTimeoutError";
  }
}

/** The image was written and verified, but the chip could not be restarted. */
export class NotRestartedError extends Error {
  constructor(
    // Error.cause needs lib ES2022; the field is declared here instead.
    readonly cause: unknown
  ) {
    super("The firmware was written, but the chip could not be restarted");
    this.name = "NotRestartedError";
  }
}

/** The chip is protected (APPROTECT); only erasing all of it unlocks it. */
export class ProtectedChipError extends Error {
  constructor() {
    super("The chip is protected; unlocking it erases all of it");
    this.name = "ProtectedChipError";
  }
}

/** What ``connectNrf54l`` may do to a protected chip. */
export interface Nrf54lUnlock {
  /** Erase a protected chip to unlock it; without it the chip is left alone. */
  allowErase?: boolean;
  /** The erase is starting: from here the chip may be blank. */
  onErase?: () => void;
  /** The caller moved on: checked right before the erase. */
  cancelled?: () => boolean;
}

/** The image puts bytes outside the chip's RRAM and UICR. */
export class ImageOutOfRangeError extends Error {
  constructor(readonly address: number) {
    super(`The image writes outside the chip's memory, at ${formatAddress(address)}`);
    this.name = "ImageOutOfRangeError";
  }
}

/** What was read back is not what was written. */
export class VerifyError extends Error {
  constructor(readonly address: number) {
    super(`Verify failed at ${formatAddress(address)}`);
    this.name = "VerifyError";
  }
}

/**
 * Word-aligned copies of ``segments``: ranges that share a word are written
 * as one, and a word the image only partly covers takes its other bytes from
 * ``current``, so only the image's bytes change.
 */
export async function alignSegments(
  segments: readonly HexSegment[],
  current: (address: number) => Promise<number>
): Promise<{ address: number; words: Uint32Array }[]> {
  const groups: { start: number; end: number; segments: HexSegment[] }[] = [];
  for (const seg of [...segments].sort((a, b) => a.address - b.address)) {
    const start = seg.address & ~3;
    const end = (seg.address + seg.data.length + 3) & ~3;
    const last = groups[groups.length - 1];
    if (last && start < last.end) {
      last.end = Math.max(last.end, end);
      last.segments.push(seg);
    } else {
      groups.push({ start, end, segments: [seg] });
    }
  }
  const out: { address: number; words: Uint32Array }[] = [];
  for (const group of groups) {
    const bytes = new Uint8Array(group.end - group.start);
    const covered = new Uint8Array(bytes.length);
    for (const seg of group.segments) {
      bytes.set(seg.data, seg.address - group.start);
      covered.fill(
        1,
        seg.address - group.start,
        seg.address - group.start + seg.data.length
      );
    }
    const view = new DataView(bytes.buffer);
    for (let at = 0; at < bytes.length; at += 4) {
      if (covered[at] & covered[at + 1] & covered[at + 2] & covered[at + 3]) continue;
      const word = await current(group.start + at);
      for (let i = 0; i < 4; i++) {
        if (!covered[at + i]) bytes[at + i] = (word >>> (i * 8)) & 0xff;
      }
    }
    const words = new Uint32Array(bytes.length / 4);
    for (let i = 0; i < words.length; i++) words[i] = view.getUint32(i * 4, true);
    out.push({ address: group.start, words });
  }
  return out;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

async function poll(
  read: () => Promise<number>,
  done: (value: number) => boolean,
  timeoutMs: number,
  what: string
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new PollTimeoutError(what);
    await sleep(10);
  }
}

/** The chip's CTRL-AP answers, so this is an nRF54L. */
async function checkCtrlAp(target: SwdTarget): Promise<void> {
  const idr = await target.readAp(CTRL_AP, AP_IDR);
  if (idr >>> 0 !== CTRL_AP_IDR) {
    throw new WrongChipError(
      `a chip that is not an nRF54L (CTRL-AP ${formatAddress(idr)})`
    );
  }
}

const isUnlocked = async (target: SwdTarget): Promise<boolean> =>
  ((await target.readAp(AHB_AP, 0x00)) & CSW_DEVICEEN) !== 0;

/** APPROTECT: erase everything through the CTRL-AP, which lifts it, then reconnect. */
async function unlock(
  target: SwdTarget,
  log: (line: string) => void,
  onErase: (() => void) | undefined
): Promise<void> {
  log("The chip is protected (APPROTECT); erasing it to unlock it");
  onErase?.();
  await target.writeAp(CTRL_AP, CTRL_AP_ERASEALL, 1);
  const status = await poll(
    () => target.readAp(CTRL_AP, CTRL_AP_ERASEALLSTATUS),
    (s) => s === ERASEALL_READYTORESET || s === ERASEALL_ERROR,
    ERASE_TIMEOUT_MS,
    "the erase"
  );
  if (status === ERASEALL_ERROR) throw new Error("The chip refused the erase");
  await sleep(10);
  await target.writeAp(CTRL_AP, CTRL_AP_RESET, 2);
  await target.writeAp(CTRL_AP, CTRL_AP_RESET, 0);
  await sleep(200);
  // The reset faults the rest of this connection; a new one reaches the chip.
  await target.connect();
  if (!(await isUnlocked(target))) throw new Error("The chip is still protected");
}

// A reset request can cut its own acknowledgement off; nothing else is expected.
const ignoreUnanswered = (err: unknown): void => {
  if (!(err instanceof DapTransferError && err.isUnanswered)) throw err;
};

/** Halt the core at its reset vector, so no firmware runs while RRAM is written. */
async function resetAndHalt(
  target: SwdTarget,
  log: (line: string) => void
): Promise<void> {
  const halted = () =>
    poll(
      () => target.read32(AHB_AP, DHCSR),
      (v) => (v & S_HALT) !== 0,
      HALT_TIMEOUT_MS,
      "the core to halt"
    );
  await target.write32(AHB_AP, DHCSR, DBGKEY | C_HALT | C_DEBUGEN);
  await halted();
  const demcr = await target.read32(AHB_AP, DEMCR);
  await target.write32(AHB_AP, DEMCR, demcr | VC_CORERESET);
  // The reset lands before the write is acknowledged on some chips.
  await target.write32(AHB_AP, AIRCR, AIRCR_SYSRESETREQ).catch(ignoreUnanswered);
  await sleep(50);
  try {
    await halted();
  } catch (err) {
    if (!(err instanceof DapTransferError || err instanceof PollTimeoutError)) throw err;
    // The reset dropped the debug connection; bring it back and halt again.
    log(`Reconnecting after the reset (${err.message})`);
    await target.connect();
    await target.write32(AHB_AP, DHCSR, DBGKEY | C_HALT | C_DEBUGEN);
    await halted();
  }
  await target.write32(AHB_AP, DEMCR, demcr & ~VC_CORERESET);
}

async function stopWatchdog(target: SwdTarget): Promise<void> {
  await target.write32(AHB_AP, WDT31 + WDT_TSEN, WDT_TSEN_KEY);
  await target.write32(AHB_AP, WDT31 + WDT_TASKS_STOP, 1);
  await target.write32(AHB_AP, WDT31 + WDT_TSEN, 0);
}

/** Which chip this is, from its part code. */
async function detectChip(target: SwdTarget): Promise<Nrf54lChip> {
  const part = await target.read32(AHB_AP, FICR_INFO_PART);
  const chip = nrf54lChipByPart(part);
  if (!chip) {
    throw new WrongChipError(`an nRF54L with part code ${formatAddress(part)}`);
  }
  return chip;
}

/**
 * Connect, unlock and tell the chip apart, leaving it running. A protected
 * chip throws ``ProtectedChipError``, untouched, unless ``allowErase`` is set;
 * null when the caller moved on before the erase.
 */
export async function connectNrf54l(
  target: SwdTarget,
  log: (line: string) => void,
  { allowErase = false, onErase, cancelled }: Nrf54lUnlock = {}
): Promise<Nrf54lChip | null> {
  const idr = await target.connect();
  log(`Debug port ${formatAddress(idr)} is up`);
  await checkCtrlAp(target);
  if (!(await isUnlocked(target))) {
    if (!allowErase) throw new ProtectedChipError();
    if (cancelled?.()) return null;
    await unlock(target, log, onErase);
  }
  const chip = await detectChip(target);
  log(`Found the ${chip.name}`);
  return chip;
}

/** Halt the core at reset and stop the watchdog: RRAM can be written. */
export async function haltNrf54l(
  target: SwdTarget,
  log: (line: string) => void
): Promise<void> {
  await resetAndHalt(target, log);
  log("Halted the core");
  await stopWatchdog(target);
}

/** Write ``segments`` into RRAM, read them back and start the new firmware. */
export async function writeNrf54l(
  target: SwdTarget,
  chip: Nrf54lChip,
  segments: readonly HexSegment[],
  hooks: Nrf54lFlashHooks
): Promise<void> {
  const log = hooks.onLog ?? (() => {});
  const outside = outOfRange(chip, segments);
  if (outside) throw new ImageOutOfRangeError(outside.address);
  throwIfAborted(hooks.signal);

  const rramc = chip.rramcBase;
  const ready = () =>
    poll(
      () => target.read32(AHB_AP, rramc + RRAMC_READY),
      (v) => (v & 1) !== 0,
      RRAMC_READY_TIMEOUT_MS,
      "the RRAM controller"
    );
  const runs = await alignSegments(segments, (a) => target.read32(AHB_AP, a));
  const totalWords = runs.reduce((n, r) => n + r.words.length, 0) * 2;
  let doneWords = 0;
  let lastPercent = -1;
  const advance = (n: number) => {
    doneWords += n;
    const percent = Math.floor((doneWords * 100) / totalWords);
    if (percent !== lastPercent) hooks.onProgress((lastPercent = percent));
    throwIfAborted(hooks.signal);
  };

  log(`Writing ${hexImageSize(segments)} bytes`);
  await target.write32(AHB_AP, rramc + RRAMC_CONFIG, RRAMC_CONFIG_WRITE);
  try {
    await ready();
    for (const run of runs) {
      log(`Writing ${run.words.length * 4} bytes at ${formatAddress(run.address)}`);
      await target.writeBlock(AHB_AP, run.address, run.words, advance);
    }
    await target.write32(AHB_AP, rramc + RRAMC_TASKS_COMMITWRITEBUF, 1);
    await ready();
  } catch (err) {
    // Best effort: the write's own failure is the one to report.
    await target.write32(AHB_AP, rramc + RRAMC_CONFIG, 0).catch(() => {});
    throw err;
  }
  await target.write32(AHB_AP, rramc + RRAMC_CONFIG, 0);

  log("Verifying");
  for (const run of runs) {
    const back = await target.readBlock(AHB_AP, run.address, run.words.length, advance);
    const bad = back.findIndex((w, i) => w !== run.words[i]);
    if (bad >= 0) throw new VerifyError(run.address + bad * 4);
  }
}

/**
 * Reset the chip into the new firmware: reset while halted, so nothing runs
 * from before the reset, then let the core go. A refused write throws
 * ``NotRestartedError``; a lost USB device throws as it is.
 */
export async function runNrf54l(
  target: SwdTarget,
  log: (line: string) => void
): Promise<void> {
  try {
    await resetAndHalt(target, log);
    await target.write32(AHB_AP, DHCSR, DBGKEY);
  } catch (err) {
    if (err instanceof DOMException) throw err;
    throw new NotRestartedError(err);
  }
}
