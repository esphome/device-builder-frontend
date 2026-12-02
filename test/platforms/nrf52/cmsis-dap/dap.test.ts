import { describe, expect, it } from "vitest";

import {
  Dap,
  DapError,
  type DapTransport,
  UsbDapTransport,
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

describe("UsbDapTransport", () => {
  it("ends a read on a full-size answer that has no trailing short packet", async () => {
    // A 64-byte answer: a USB read for more than 64 bytes would wait for more.
    const answer = new Uint8Array(64);
    answer[0] = 0x05;
    const device = {
      configuration: {
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                interfaceClass: 0xff,
                interfaceName: "CMSIS-DAP v2",
                endpoints: [
                  { type: "bulk", direction: "out", endpointNumber: 1 },
                  { type: "bulk", direction: "in", endpointNumber: 2 },
                ],
              },
            ],
          },
        ],
      },
      open: async () => {},
      close: async () => {},
      claimInterface: async () => {},
      releaseInterface: async () => {},
      transferOut: async () => ({ status: "ok" }),
      transferIn: (_ep: number, length: number) =>
        length > answer.length
          ? new Promise<never>(() => {})
          : Promise.resolve({ status: "ok", data: new DataView(answer.buffer) }),
    } as unknown as USBDevice;
    const transport = await UsbDapTransport.open(device);
    const command = new Uint8Array([0x05, 0, 0]);
    await expect(transport.exchange(command, 64)).resolves.toHaveLength(64);
  });
});
