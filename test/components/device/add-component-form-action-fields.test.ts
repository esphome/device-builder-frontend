/**
 * @vitest-environment happy-dom
 *
 * Action-list (TRIGGER) fields can't be filled in the add form, so they
 * don't gate Add, and their "Edit actions" button submits the add with the
 * field's path so the dialog can open its editor.
 */
import { describe, expect, it } from "vitest";

import "../../_mock-webawesome.js";

import { identityLocalize } from "../../_dom.js";
import type { ComponentCatalogEntry } from "../../../src/api/types/components.js";
import { ConfigEntryType } from "../../../src/api/types/config-entries.js";
import { ESPHomeAddComponentForm } from "../../../src/components/device/add-component-form.js";
import { makeConfigEntry } from "../../util/_make-config-entry.js";

interface Submit {
  fields: Record<string, unknown>;
  actionField: string[] | null;
}

const BANG_BANG = {
  id: "climate.bang_bang",
  required_groups: [{ kind: "at_least_one", keys: ["cool_action", "heat_action"] }],
  config_entries: [
    makeConfigEntry({ key: "sensor", type: ConfigEntryType.STRING, required: true }),
    makeConfigEntry({
      key: "idle_action",
      type: ConfigEntryType.TRIGGER,
      required: true,
    }),
    makeConfigEntry({ key: "cool_action", type: ConfigEntryType.TRIGGER }),
    makeConfigEntry({ key: "heat_action", type: ConfigEntryType.TRIGGER }),
  ],
} as unknown as ComponentCatalogEntry;

function makeForm(component: ComponentCatalogEntry) {
  const form = new ESPHomeAddComponentForm();
  const submits: Submit[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internals = form as any;
  internals.component = component;
  internals.yaml = "";
  internals._localize = identityLocalize;
  form.addEventListener("form-submit", (e) => {
    submits.push((e as CustomEvent<Submit>).detail);
  });
  return { form, internals, submits };
}

describe("add-component-form action-list fields", () => {
  it("submits once the non-action fields are filled", () => {
    const { form, internals, submits } = makeForm(BANG_BANG);
    form.requestSubmit();
    expect(submits).toHaveLength(0);

    internals._values = { sensor: "room_temp" };
    form.requestSubmit();
    expect(submits).toEqual([{ fields: { sensor: "room_temp" }, actionField: null }]);
  });

  it("submits with the field path from Edit actions", () => {
    const { internals, submits } = makeForm(BANG_BANG);
    internals._values = { sensor: "room_temp" };
    internals._onEditActionField(
      new CustomEvent("edit-action-field", { detail: { path: ["heat_action"] } })
    );
    expect(submits).toEqual([
      { fields: { sensor: "room_temp" }, actionField: ["heat_action"] },
    ]);
  });

  it("does not submit from Edit actions while a fillable field is missing", () => {
    const { internals, submits } = makeForm(BANG_BANG);
    internals._onEditActionField(
      new CustomEvent("edit-action-field", { detail: { path: ["heat_action"] } })
    );
    expect(submits).toHaveLength(0);
  });

  it("still holds a group with a fillable member", () => {
    const mixed = {
      id: "x.mixed",
      required_groups: [{ kind: "at_least_one", keys: ["level", "on_action"] }],
      config_entries: [
        makeConfigEntry({ key: "level", type: ConfigEntryType.STRING }),
        makeConfigEntry({ key: "on_action", type: ConfigEntryType.TRIGGER }),
      ],
    } as unknown as ComponentCatalogEntry;
    const { form, submits } = makeForm(mixed);
    form.requestSubmit();
    expect(submits).toHaveLength(0);
  });
});
