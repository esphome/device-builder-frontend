import { describe, expect, it, vi } from "vitest";

vi.mock(
  "../../../src/components/device/device-section-config/shortcut-target.js",
  () => ({
    resolveComponentId: () => null,
  })
);

import { addedLanding } from "../../../src/components/device/add-component-dialog-landing.js";

describe("addedLanding", () => {
  it("falls back to the form section when the instance id can't be resolved", () => {
    const yaml =
      "esphome:\n  name: foo\nclimate:\n  - platform: bang_bang\n    sensor: t\n";
    const landing = addedLanding(
      { yaml, componentId: "climate.bang_bang", actionField: ["heat_action"] },
      null
    );
    expect(landing).toEqual({
      select: { sectionKey: "climate.bang_bang", fromLine: 4 },
      range: { fromLine: 4, toLine: 5 },
    });
  });
});
