import { describe, expect, it } from "vitest";
import type { FirmwareRepositoryRecord } from "../../src/api/types/firmware-repository.js";
import {
  compareFirmwareRecordsLatestFirst,
  firmwareDisplayName,
} from "../../src/components/firmware-repository/record-utils.js";

const record: FirmwareRepositoryRecord = {
  device: "kitchen",
  version: "1.0.0",
  summary: "Release",
  status: "saved",
  yaml: "kitchen/1.0.0.yaml",
  saved_at: "2026-01-01T00:00:00Z",
};

describe("firmware repository record utilities", () => {
  it("sorts by compile date, then natural version when dates are absent or equal", () => {
    const records = [
      { ...record, version: "2", compiled_at: null },
      { ...record, version: "1", compiled_at: "2026-01-01T00:00:00Z" },
      { ...record, version: "3", compiled_at: "2026-02-01T00:00:00Z" },
      { ...record, version: "10", compiled_at: null },
      { ...record, version: "4", compiled_at: "2026-01-01T00:00:00Z" },
    ];
    expect(
      records.sort(compareFirmwareRecordsLatestFirst).map((entry) => entry.version)
    ).toEqual(["3", "4", "1", "10", "2"]);
  });

  it("uses the friendly name, ESPHome name, fallback, then device", () => {
    expect(
      firmwareDisplayName(
        { ...record, friendly_name: "Friendly", esphome_name: "ESP" },
        "Fallback"
      )
    ).toBe("Friendly");
    expect(firmwareDisplayName({ ...record, esphome_name: "ESP" }, "Fallback")).toBe(
      "ESP"
    );
    expect(firmwareDisplayName(record, "Fallback")).toBe("Fallback");
    expect(firmwareDisplayName(record)).toBe("kitchen");
  });
});
