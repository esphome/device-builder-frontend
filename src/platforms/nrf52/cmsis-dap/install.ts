/**
 * The Device Builder's install through a CMSIS-DAP debugger, such as the one
 * on the Seeed XIAO nRF54LM20A: compile, download the hex images ESPHome's
 * own ``upload_using_cmsis_dap`` writes, then one user-gesture step that
 * picks the debugger and writes them into whichever nRF54L it finds behind
 * it. Works whatever firmware the chip runs.
 */
import type { FirmwareBinary } from "../../../api/types/firmware-jobs.js";
import type { LocalizeFunc } from "../../../common/localize.js";
import type { ESPHomeFirmwareInstallDialog } from "../../../components/firmware-install-dialog.js";
import { installLog } from "../../../components/firmware-install-dialog/browser-flash-steps.js";
import {
  compileOrFail,
  fetchBinaries,
  runGuard,
} from "../../../components/firmware-install-dialog/install-flow.js";
import { getErrorMessage } from "../../../util/error-message.js";
import { parseIntelHex } from "../../../util/intel-hex.js";
import { notifyError } from "../../../util/notify.js";
import { openFailureMessage } from "../../../util/serial-open-error.js";
import { requestSerialPort } from "../../../util/web-serial.js";
import { isWebUsbSupported } from "../../../util/web-usb.js";
import {
  type BrowserInstall,
  FLASH_ACTION_KEY,
  FlashImageSlot,
} from "../../platform-support.js";
import { NRF54L_CHIPS } from "./chips.js";
import { cmsisDapFailureCopy, CmsisDapFlashError, flashCmsisDap } from "./flash.js";
import { type CmsisDapImage, parseCmsisDapImage } from "./image.js";

declare module "../../platform-support.js" {
  interface BrowserFlasherSteps {
    "nrf-cmsis-dap": "nrf-cmsis-dap-ready" | "nrf-cmsis-dap-erase";
  }
}

// Paths under the build directory, as ESPHome's ``upload_using_cmsis_dap``
// picks them. merged.hex only exists on SDKs before 3.4.0 (MCUboot and the
// app together); a newer build is MCUboot plus the signed app, or the app
// alone without MCUboot.
const MERGED_HEX = "zephyr/merged.hex";
const APP_HEX = "zephyr/zephyr.hex";
const MCUBOOT_HEX = "mcuboot/zephyr/zephyr.hex";
const SIGNED_APP_HEX = "zephyr/zephyr/zephyr.signed.hex";

/**
 * Whether the app hex this build made is linked behind a bootloader: one
 * that does not start at address 0 sits in an MCUboot slot, so MCUboot and the
 * signed app are written instead. Read from the build, not from the device's
 * metadata, which describes the compile before it.
 */
export function appNeedsMcuboot(appHex: string): boolean {
  try {
    return parseIntelHex(appHex)[0].address !== 0;
  } catch {
    // The parse of the image reports it.
    return false;
  }
}

/** The hex texts that make up the firmware, in write order; null when the build has none. */
async function downloadHexTexts(
  binaries: readonly FirmwareBinary[],
  download: (file: string) => Promise<string>
): Promise<string[] | null> {
  const listed = (file: string) => binaries.some((b) => b.file === file);
  if (listed(MERGED_HEX)) return [await download(MERGED_HEX)];
  if (!listed(APP_HEX)) return null;
  const app = await download(APP_HEX);
  if (!appNeedsMcuboot(app)) return [app];
  // Not listed for download: the backend serves any file of the build.
  return [await download(MCUBOOT_HEX), await download(SIGNED_APP_HEX)];
}

const cmsisDapImage = new FlashImageSlot<CmsisDapImage>();
// The probe behind a protected chip, kept for the erase the user may allow on it.
const protectedProbes = new WeakMap<ESPHomeFirmwareInstallDialog, USBDevice>();

function showReady(host: ESPHomeFirmwareInstallDialog): void {
  protectedProbes.delete(host);
  host._step = "nrf-cmsis-dap-ready";
  host._statusMessage = host._localize("firmware.cmsis_dap_ready_title");
}

/** Compile, download and parse the hex images, then show the ready step. */
async function startCmsisDapInstall(host: ESPHomeFirmwareInstallDialog): Promise<void> {
  const device = host._device;
  if (!device) return;
  const live = runGuard(host);
  const stale = () => !live() || host._device !== device;
  if (!(await compileOrFail(host, device.configuration)) || stale()) return;

  host._statusMessage = host._localize("firmware.status_downloading");
  host._step = "downloading";
  const binaries = await fetchBinaries(host, device.configuration);
  if (!binaries || stale()) return;
  let texts: string[] | null;
  try {
    texts = await downloadHexTexts(binaries, async (file) =>
      new TextDecoder().decode(
        await host._api.firmwareDownloadBytes(device.configuration, file)
      )
    );
  } catch (err) {
    if (!stale()) {
      host._fail(host._localize("firmware.download_failed"), getErrorMessage(err));
    }
    return;
  }
  if (stale()) return;
  if (!texts) {
    host._fail(host._localize("firmware.cmsis_dap_no_hex"));
    return;
  }
  const parsed = parseCmsisDapImage(texts);
  if ("key" in parsed) {
    host._fail(host._localize(parsed.key), parsed.detail);
    return;
  }
  cmsisDapImage.set(host, parsed);
  showReady(host);
}

/**
 * Pick the probe and write the image; runs from the Flash click (user
 * gesture). ``erase`` writes through the probe the erase was allowed for.
 */
async function flashOverProbe(
  host: ESPHomeFirmwareInstallDialog,
  erase = false
): Promise<void> {
  const image = cmsisDapImage.get(host);
  if (!image || host._flashBusy) return;
  const probe = erase ? protectedProbes.get(host) : undefined;
  if (erase && !probe) return;
  protectedProbes.delete(host);
  const device = host._device;
  const live = runGuard(host);
  const stillCurrent = () =>
    live() && host._device === device && cmsisDapImage.get(host) === image;
  host._flashBusy = true;
  const abort = new AbortController();
  host._flashAbort = abort;
  let flashed: boolean;
  try {
    flashed = await flashCmsisDap(image.segments, {
      probe,
      allowErase: erase,
      expectedMcu: device?.mcu,
      signal: abort.signal,
      cancelled: () => !stillCurrent(),
      onLog: installLog(host, stillCurrent),
      onDeviceOpened: () => {
        if (!stillCurrent()) return;
        host._flashBusy = false;
        host._step = "flashing";
        host._statusMessage = host._localize("firmware.status_flashing");
        host._flashPercent = 0;
      },
      onProgress: (percent) => {
        if (stillCurrent()) host._flashPercent = percent;
      },
    });
  } catch (err) {
    if (!stillCurrent()) return;
    if (err instanceof CmsisDapFlashError && err.kind === "protected" && err.probe) {
      protectedProbes.set(host, err.probe);
      host._step = "nrf-cmsis-dap-erase";
      host._statusMessage = host._localize("firmware.cmsis_dap_protected_title");
      return;
    }
    const { title, detail } = cmsisDapFailureCopy(err, host._localize);
    host._fail(title, detail);
    return;
  } finally {
    if (stillCurrent()) host._flashBusy = false;
    if (host._flashAbort === abort) host._flashAbort = null;
  }
  if (!flashed || !stillCurrent()) return;
  host._statusMessage = host._localize("firmware.status_done");
  host._step = "done";
}

/**
 * The console is on a serial port the flash did not open (an on-board
 * debugger's bridge, or the chip's own USB); pick it for the logs.
 */
async function pickLogsSerialPort(localize: LocalizeFunc): Promise<SerialPort | null> {
  try {
    return await requestSerialPort();
  } catch (err) {
    notifyError(
      openFailureMessage(err, localize, "dashboard.logs_web_serial_open_failed")
    );
    return null;
  }
}

export const nrfCmsisDapInstall: BrowserInstall<"nrf-cmsis-dap"> = {
  id: "nrf-cmsis-dap",
  methodKey: "nrf_cmsis_dap",
  // It writes MCUboot itself; ESPHome takes a debugger for these builds only.
  // The chip is found behind the debugger, so an unknown one is offered too.
  chips: NRF54L_CHIPS.map((c) => c.mcu),
  writesUnknownChip: true,
  bootloaders: ["mcuboot"],
  available: isWebUsbSupported,
  icon: "usb",
  holdsPort: () => false,
  image: cmsisDapImage,
  start: startCmsisDapInstall,
  showFirstStep: showReady,
  pickLogsPort: pickLogsSerialPort,
  steps: {
    "nrf-cmsis-dap-ready": {
      detailKey: "firmware.cmsis_dap_ready_desc",
      footer: () => ({ primary: { run: flashOverProbe, labelKey: FLASH_ACTION_KEY } }),
    },
    "nrf-cmsis-dap-erase": {
      detailKey: "firmware.cmsis_dap_protected_desc",
      footer: () => ({
        primary: {
          run: (host) => flashOverProbe(host, true),
          labelKey: "firmware.cmsis_dap_erase_and_flash",
        },
      }),
    },
  },
};
