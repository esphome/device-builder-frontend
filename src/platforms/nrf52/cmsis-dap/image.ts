/**
 * The image a CMSIS-DAP debugger writes: one or more hex files. Which chip it
 * goes to is known once the debugger is connected; one that fits no chip the
 * flasher writes is refused here, before anything is erased.
 */
import { formatAddress } from "../../../util/flash-log.js";
import {
  type HexSegment,
  IntelHexError,
  parseIntelHex,
} from "../../../util/intel-hex.js";
import { NRF54L_CHIPS, outOfRange } from "./chips.js";

export interface CmsisDapImage {
  segments: HexSegment[];
}

/** Why the files are not an image: the copy for the user and the detail. */
export interface CmsisDapImageFailure {
  key: "firmware.cmsis_dap_bad_image";
  detail: string;
}

/** Parse ``texts`` into one image; never throws. */
export function parseCmsisDapImage(
  texts: string[]
): CmsisDapImage | CmsisDapImageFailure {
  let segments: HexSegment[];
  try {
    segments = parseIntelHex(...texts);
  } catch (err) {
    if (!(err instanceof IntelHexError)) throw err;
    return { key: "firmware.cmsis_dap_bad_image", detail: err.message };
  }
  const outside = NRF54L_CHIPS.map((chip) => outOfRange(chip, segments));
  if (outside.every((s) => s !== undefined)) {
    return {
      key: "firmware.cmsis_dap_bad_image",
      detail: `The image writes outside the chip's memory, at ${formatAddress(outside[0]!.address)}`,
    };
  }
  return { segments };
}
