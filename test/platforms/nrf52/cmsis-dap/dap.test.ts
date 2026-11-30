import { describe, expect, it } from "vitest";

import {
  Dap,
  DapError,
  type DapTransport,
} from "../../../../src/platforms/nrf52/cmsis-dap/dap.js";

/** A probe that answers every command with ``response``. */
const answering = (response: number[]): DapTransport => ({
  exchange: async () => new Uint8Array(response),
  close: async () => {},
});

describe("Dap", () => {
  it("refuses a DAP_Transfer answer too short for the words read", async () => {
    // Command echo, 1 transfer done, ACK OK, then only 2 of the word's 4 bytes.
    const dap = new Dap(answering([0x05, 1, 1, 0xaa, 0xbb]));
    await expect(dap.transfer([{ request: 0, read: true }])).rejects.toThrow(DapError);
  });

  it("refuses a DAP_TransferBlock answer too short for the words read", async () => {
    // Command echo, 2 words done, ACK OK, then one word.
    const dap = new Dap(answering([0x06, 2, 0, 1, 1, 2, 3, 4]));
    await expect(dap.readBlock(0, 2)).rejects.toThrow(DapError);
  });

  it("reads the words of a full answer", async () => {
    const dap = new Dap(answering([0x06, 1, 0, 1, 0x78, 0x56, 0x34, 0x12]));
    expect(Array.from(await dap.readBlock(0, 1))).toEqual([0x12345678]);
  });
});
