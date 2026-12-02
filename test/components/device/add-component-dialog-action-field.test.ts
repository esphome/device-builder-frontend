/**
 * @vitest-environment happy-dom
 *
 * An add submitted from an action list's "Edit actions" lands on that
 * field's automation editor instead of the component's form section.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../_mock-webawesome.js";

vi.mock("../../../src/components/device/add-component-form.js", () => ({}));
vi.mock("../../../src/components/device/component-catalog.js", () => ({}));
vi.mock("sonner-js", () => ({ default: { success: vi.fn(), error: vi.fn() } }));

import { _clearComponentCache } from "../../../src/util/component-name-cache.js";
import { makeComponentEntry } from "../../util/_make-component-entry.js";
import { makeAddComponentDialogHost } from "./_add-component-dialog-host.js";

const YAML = "esphome:\n  name: foo\n";

interface Internals {
  _selected: unknown;
  _submitComponent: (
    fields: Record<string, unknown>,
    notify?: boolean,
    actionField?: string[] | null
  ) => Promise<void>;
}

const capture = (el: EventTarget) => {
  const seen: { sectionKey: string; fromLine?: number }[] = [];
  el.addEventListener("section-select", (e) =>
    seen.push((e as CustomEvent<{ sectionKey: string; fromLine?: number }>).detail)
  );
  return seen;
};

function makeDialog(merged: string) {
  const host = makeAddComponentDialogHost<Internals>({ yaml: YAML, mergedYaml: merged });
  host.d._selected = makeComponentEntry("climate.bang_bang", {
    name: "Bang Bang Climate Controller",
    category: "climate",
  });
  return host;
}

afterEach(() => {
  _clearComponentCache();
  vi.clearAllMocks();
});

describe("add-component-dialog action-field landing", () => {
  it("opens the action editor for an instance with an explicit id", async () => {
    const merged = `${YAML}climate:\n  - platform: bang_bang\n    id: room\n    sensor: t\n`;
    const { dialog, d } = makeDialog(merged);
    const seen = capture(dialog);

    await d._submitComponent({ id: "room", sensor: "t" }, false, ["heat_action"]);

    expect(seen).toEqual([
      { sectionKey: "automation:component_action:room:heat_action" },
    ]);
  });

  it("opens the action editor for an instance without an id", async () => {
    const merged = `${YAML}climate:\n  - platform: bang_bang\n    sensor: t\n`;
    const { dialog, d } = makeDialog(merged);
    const seen = capture(dialog);

    await d._submitComponent({ sensor: "t" }, false, ["heat_action"]);

    expect(seen).toEqual([
      { sectionKey: "automation:component_action:climate_0:heat_action" },
    ]);
  });

  it("lands on the form section for a plain add", async () => {
    const merged = `${YAML}climate:\n  - platform: bang_bang\n    id: room\n    sensor: t\n`;
    const { dialog, d } = makeDialog(merged);
    const seen = capture(dialog);

    await d._submitComponent({ id: "room", sensor: "t" });

    expect(seen).toEqual([{ sectionKey: "climate.bang_bang", fromLine: 4 }]);
  });
});
