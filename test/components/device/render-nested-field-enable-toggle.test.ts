/**
 * Tests for the optional-entity enable toggle.
 *
 * Optional entity sub-readings (a debug component's per-metric
 * sensors, a DHT's temperature/humidity) only land in YAML once
 * their group holds a value, so an untouched one is silently "off".
 * ``renderNestedField`` gives those a ``wa-switch``; ``onEnableToggle``
 * is the change handler: on restores the stashed config (or seeds
 * whichever identity field or defaulted child the schema offers)
 * and expands, off stashes
 * then clears the group so the block leaves the YAML. Switch state
 * derives from the current values (loaded from YAML), so it round-trips.
 */
import { describe, expect, it, vi } from "vitest";
import {
  type ConfigEntry,
  ConfigEntryType,
} from "../../../src/api/types/config-entries.js";
import type { RenderCtx } from "../../../src/components/device/config-entry-renderers-shared.js";
import { renderNestedField } from "../../../src/components/device/config-entry-renderers.js";
import {
  clearEnableStash,
  onEnableToggle,
} from "../../../src/components/device/config-entry-renderers/nested.js";
import { makeConfigEntry } from "../../../src/util/config-entry-defaults.js";
import { getIn, setIn } from "../../../src/util/nested-values.js";
import { findElementBindings, makeRenderCtx } from "./_renderer-fixtures.js";

function makeSensorEntry(overrides: Partial<ConfigEntry> = {}): ConfigEntry {
  return makeConfigEntry({
    key: "min_free",
    type: ConfigEntryType.NESTED,
    platform_type: "sensor",
    config_entries: [makeConfigEntry({ key: "name", type: ConfigEntryType.STRING })],
    ...overrides,
  });
}

// A light's initial_state: no name, no declaring id — nothing to seed.
function makeInitialStateEntry(): ConfigEntry {
  return makeConfigEntry({
    key: "initial_state",
    type: ConfigEntryType.NESTED,
    platform_type: "light",
    config_entries: [
      makeConfigEntry({ key: "brightness", type: ConfigEntryType.FLOAT }),
      makeConfigEntry({
        key: "power_supply",
        type: ConfigEntryType.ID,
        references_component: "power_supply",
      }),
    ],
  });
}

const switchesOf = (tpl: unknown) => findElementBindings(tpl, "wa-switch");

const DEMANDS = [{ kind: "exactly_one" as const, keys: ["pwm", "dac"] }];

describe("renderNestedField enable switch", () => {
  it("renders the switch for an optional entity sub-reading", () => {
    const tpl = renderNestedField(makeSensorEntry(), ["min_free"], makeRenderCtx({}));
    expect(switchesOf(tpl)).toHaveLength(1);
  });

  it("omits the switch for a plain nested group (no platform_type)", () => {
    const entry = makeSensorEntry({ platform_type: null });
    expect(
      switchesOf(renderNestedField(entry, ["min_free"], makeRenderCtx({})))
    ).toHaveLength(0);
  });

  it("renders the switch for a plain block a required group demands", () => {
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({
          key: "divider",
          type: ConfigEntryType.INTEGER,
          default_value: "1",
        }),
      ],
    });
    const ctx = makeRenderCtx({}, { overrides: { requiredGroups: DEMANDS } });
    expect(switchesOf(renderNestedField(entry, ["pwm"], ctx))).toHaveLength(1);
  });

  it("omits it when the demanded block has nothing to write", () => {
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({ key: "divider", type: ConfigEntryType.INTEGER }),
      ],
    });
    const ctx = makeRenderCtx({}, { overrides: { requiredGroups: DEMANDS } });
    expect(switchesOf(renderNestedField(entry, ["pwm"], ctx))).toHaveLength(0);
  });

  it("keeps a set block with no paintable field collapsed across renders", () => {
    const entry = makeSensorEntry({ key: "pwm" });
    const ctx = makeRenderCtx(
      { pwm: { name: "PWM" } },
      { overrides: { filterRenderable: () => [] } }
    );
    renderNestedField(entry, ["pwm"], ctx);
    expect(ctx.seedNestedOpen).not.toHaveBeenCalled();
  });

  it("omits it for a same-named block below the top level", () => {
    const entry = makeSensorEntry({ key: "pwm", platform_type: null });
    const ctx = makeRenderCtx({}, { overrides: { requiredGroups: DEMANDS } });
    expect(switchesOf(renderNestedField(entry, ["fan", "pwm"], ctx))).toHaveLength(0);
  });

  it("omits the switch for a required entity group", () => {
    const entry = makeSensorEntry({ required: true });
    expect(
      switchesOf(renderNestedField(entry, ["min_free"], makeRenderCtx({})))
    ).toHaveLength(0);
  });

  it("reflects the group's current value as the switch checked state", () => {
    const [sw] = switchesOf(
      renderNestedField(
        makeSensorEntry(),
        ["min_free"],
        makeRenderCtx({ min_free: { name: "x" } })
      )
    );
    expect(sw[".checked"]).toBe(true);
  });

  it("renders the switch disabled for a board-locked entry", () => {
    const [sw] = switchesOf(
      renderNestedField(
        makeSensorEntry({ locked: true }),
        ["min_free"],
        makeRenderCtx({})
      )
    );
    expect(sw["?disabled"]).toBe(true);
    expect(sw[".checked"]).toBe(false);
  });
});

describe("onEnableToggle", () => {
  it("enabling with no stash seeds the name with the entity label and expands", () => {
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry: makeSensorEntry(),
      path: ["min_free"],
      key: "min_free",
      isOpen: false,
      checked: true,
      label: "Min Free",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["min_free", "name"], "Min Free");
    expect(ctx.toggleNested).toHaveBeenCalledWith("min_free");
  });

  it("does not re-expand an already-open group on enable", () => {
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry: makeSensorEntry(),
      path: ["min_free"],
      key: "min_free",
      isOpen: true,
      checked: true,
      label: "Min Free",
      ctx,
    });
    expect(ctx.toggleNested).not.toHaveBeenCalled();
  });

  it("disabling clears the whole group and collapses it", () => {
    const ctx = makeRenderCtx({ min_free: { name: "Min Free" } });
    onEnableToggle({
      entry: makeSensorEntry(),
      path: ["min_free"],
      key: "min_free",
      isOpen: true,
      checked: false,
      label: "Min Free",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["min_free"], undefined);
    expect(ctx.toggleNested).toHaveBeenCalledWith("min_free");
  });

  it("restores the stashed config on off/on so no work is lost", () => {
    const configured = { name: "Custom", unit_of_measurement: "%", accuracy_decimals: 2 };
    // emitChange mutates a live values object so the re-enable's getAt
    // sees the cleared group, as the form's reducer would. One ctx ⇒
    // one stashOwner, so the disable-time stash survives to re-enable.
    let values: Record<string, unknown> = { min_free: { ...configured } };
    const ctx = makeRenderCtx(
      {},
      {
        overrides: {
          emitChange: vi.fn((path: string[], value: unknown) => {
            values = setIn(values, path, value);
          }),
          getAt: (path: string[]) => getIn(values, path),
        },
      }
    );

    onEnableToggle({
      entry: makeSensorEntry(),
      path: ["min_free"],
      key: "min_free",
      isOpen: true,
      checked: false,
      label: "Min Free",
      ctx,
    });
    expect(getIn(values, ["min_free"])).toBeUndefined();

    onEnableToggle({
      entry: makeSensorEntry(),
      path: ["min_free"],
      key: "min_free",
      isOpen: false,
      checked: true,
      label: "Min Free",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenLastCalledWith(["min_free"], configured);
  });

  it("seeds afresh once the owner's stash is cleared on a re-target", () => {
    let values: Record<string, unknown> = { min_free: { name: "Custom" } };
    const ctx = makeRenderCtx(
      {},
      {
        overrides: {
          emitChange: vi.fn((path: string[], value: unknown) => {
            values = setIn(values, path, value);
          }),
          getAt: (path: string[]) => getIn(values, path),
        },
      }
    );
    const toggle = (checked: boolean) =>
      onEnableToggle({
        entry: makeSensorEntry(),
        path: ["min_free"],
        key: "min_free",
        isOpen: true,
        checked,
        label: "Min Free",
        ctx,
      });

    toggle(false);
    clearEnableStash(ctx.stashOwner);
    toggle(true);

    expect(getIn(values, ["min_free"])).toEqual({ name: "Min Free" });
  });

  it("seeds a unique id when the group has no name field (#2459)", () => {
    // pipsolar's output sub-entities reject ``name:`` and require an id.
    const entry = makeConfigEntry({
      key: "battery_float_voltage",
      type: ConfigEntryType.NESTED,
      platform_type: "output",
      config_entries: [
        makeConfigEntry({ key: "id", type: ConfigEntryType.ID, required: true }),
        makeConfigEntry({ key: "inverted", type: ConfigEntryType.BOOLEAN }),
      ],
    });
    const ctx = makeRenderCtx(
      {},
      {
        overrides: {
          yaml: "output:\n  - platform: pipsolar\n    id: battery_float_voltage_1\n",
        },
      }
    );
    onEnableToggle({
      entry: entry,
      path: ["battery_float_voltage"],
      key: "battery_float_voltage",
      isOpen: false,
      checked: true,
      label: "Battery Float Voltage",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(
      ["battery_float_voltage", "id"],
      "battery_float_voltage_2"
    );
    expect(ctx.toggleNested).toHaveBeenCalledWith("battery_float_voltage");
  });

  it("seeds an optional declaring id — it is the group's only identity", () => {
    // opentherm's output sub-entities: no name, id present but not required.
    const entry = makeConfigEntry({
      key: "t_set",
      type: ConfigEntryType.NESTED,
      platform_type: "output",
      config_entries: [
        makeConfigEntry({ key: "id", type: ConfigEntryType.ID }),
        makeConfigEntry({
          key: "power_supply",
          type: ConfigEntryType.ID,
          references_component: "power_supply",
        }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry: entry,
      path: ["t_set"],
      key: "t_set",
      isOpen: false,
      checked: true,
      label: "T Set",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["t_set", "id"], "t_set_1");
  });

  it("seeds a child's own default when the block has no name or id", () => {
    // emc2101's pwm: only defaulted tuning fields, none of them identity.
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({
          key: "divider",
          type: ConfigEntryType.INTEGER,
          default_value: "1",
        }),
      ],
    });
    const ctx = makeRenderCtx({}, { overrides: { requiredGroups: DEMANDS } });
    onEnableToggle({
      entry,
      path: ["pwm"],
      key: "pwm",
      isOpen: false,
      checked: true,
      label: "PWM",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["pwm", "divider"], "1");
  });

  it("seeds a defaulted child for an undemanded entity block whose presence matters", () => {
    // A light's power_estimation: no name or id, but turning it on with its
    // defaults enables estimation, so the switch must be able to write it.
    const entry = makeConfigEntry({
      key: "power_estimation",
      type: ConfigEntryType.NESTED,
      platform_type: "light",
      config_entries: [
        makeConfigEntry({
          key: "idle_ma_per_led",
          type: ConfigEntryType.FLOAT,
          default_value: "1.0",
        }),
        makeConfigEntry({
          key: "ma_per_led_red",
          type: ConfigEntryType.FLOAT,
          default_value: "20.0",
        }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["power_estimation"],
      key: "power_estimation",
      isOpen: false,
      checked: true,
      label: "Power Estimation",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(
      ["power_estimation", "idle_ma_per_led"],
      "1.0"
    );
    expect(ctx.toggleNested).toHaveBeenCalledWith("power_estimation");
  });

  // A switch's restore_state: no name or id, but state defaults to KEEP
  // and presence alone restores the saved state at boot.
  it("seeds a defaulted child for a switch's restore_state block", () => {
    const entry = makeConfigEntry({
      key: "restore_state",
      type: ConfigEntryType.NESTED,
      platform_type: "switch",
      config_entries: [
        makeConfigEntry({
          key: "state",
          type: ConfigEntryType.STRING,
          default_value: "KEEP",
        }),
        makeConfigEntry({ key: "storage", type: ConfigEntryType.STRING }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["restore_state"],
      key: "restore_state",
      isOpen: false,
      checked: true,
      label: "Restore State",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["restore_state", "state"], "KEEP");
    expect(ctx.toggleNested).toHaveBeenCalledWith("restore_state");
  });

  it("keeps the no-op for an undemanded plain block with a defaulted child", () => {
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({
          key: "divider",
          type: ConfigEntryType.INTEGER,
          default_value: "1",
        }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["pwm"],
      key: "pwm",
      isOpen: false,
      checked: true,
      label: "PWM",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["pwm"], undefined);
  });

  it("never seeds the label into a plain block's name", () => {
    // Only an entity's ``name`` is a display label.
    const entry = makeSensorEntry({ key: "pwm", platform_type: null });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["pwm"],
      key: "pwm",
      isOpen: false,
      checked: true,
      label: "PWM",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["pwm"], undefined);
  });

  it("never seeds a reference child's default", () => {
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({
          key: "output_id",
          type: ConfigEntryType.STRING,
          default_value: "out_1",
          references_component: "output",
        }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["pwm"],
      key: "pwm",
      isOpen: false,
      checked: true,
      label: "PWM",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["pwm"], undefined);
  });

  it("renders a block with no paintable field closed even when marked open", () => {
    const entry = makeSensorEntry({ key: "pwm" });
    const open = { nestedOpenSections: new Set(["pwm"]) };
    const body = (overrides: Partial<RenderCtx>) =>
      JSON.stringify(
        renderNestedField(entry, ["pwm"], makeRenderCtx({}, { overrides }))
      ).includes("nested-fields");
    expect(body(open)).toBe(true);
    expect(body({ ...open, filterRenderable: () => [] })).toBe(false);
  });

  it("says what an enabled block with no field to show holds", () => {
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [
        makeConfigEntry({ key: "divider", label: "Divider", default_value: "1" }),
      ],
    });
    const shown = (values: Record<string, unknown>) =>
      JSON.stringify(
        renderNestedField(
          entry,
          ["pwm"],
          makeRenderCtx(values, {
            overrides: { filterRenderable: () => [], requiredGroups: DEMANDS },
          })
        )
      ).includes("device.enabled_block_sets");
    expect(shown({ pwm: { divider: "1" } })).toBe(true);
    expect(shown({})).toBe(false);
    // Only nested values: nothing primitive to name, so no bare label.
    expect(shown({ pwm: { curve: { a: 1 } } })).toBe(false);
    // The sentence itself names the child by its label.
    const spoken = JSON.stringify(
      renderNestedField(
        entry,
        ["pwm"],
        makeRenderCtx(
          { pwm: { divider: "1" } },
          {
            overrides: {
              filterRenderable: () => [],
              requiredGroups: DEMANDS,
              localize: (key: string, params?: Record<string, unknown>) =>
                params?.values ? `${key}|${String(params.values)}` : key,
            },
          }
        )
      )
    );
    expect(spoken).toContain("device.enabled_block_sets|Divider: 1");
  });

  it("hands the toggle the raw open state of a fieldless block, so off collapses it", () => {
    const entry = makeSensorEntry({ key: "pwm" });
    const ctx = makeRenderCtx(
      { pwm: { name: "PWM" } },
      {
        overrides: {
          filterRenderable: () => [],
          nestedOpenSections: new Set(["pwm"]),
        },
      }
    );
    const [sw] = switchesOf(renderNestedField(entry, ["pwm"], ctx));
    (sw["@change"] as (e: Event) => void)({
      target: { checked: false },
    } as unknown as Event);
    expect(ctx.toggleNested).toHaveBeenCalledWith("pwm");
  });

  it("names a seeded child the form drops even when the block paints other fields", () => {
    const divider = makeConfigEntry({
      key: "divider",
      label: "Divider",
      advanced: true,
      default_value: "1",
    });
    const mode = makeConfigEntry({ key: "mode", label: "Mode", required: true });
    const entry = makeSensorEntry({
      key: "pwm",
      platform_type: null,
      config_entries: [divider, mode],
    });
    const spoken = JSON.stringify(
      renderNestedField(
        entry,
        ["pwm"],
        makeRenderCtx(
          { pwm: { divider: "1", mode: "fast" } },
          {
            overrides: {
              filterRenderable: () => [mode],
              requiredGroups: DEMANDS,
              localize: (key: string, params?: Record<string, unknown>) =>
                params?.values ? `${key}|${String(params.values)}` : key,
            },
          }
        )
      )
    );
    expect(spoken).toContain("device.enabled_block_sets|Divider: 1");
    expect(spoken).not.toContain("Mode: fast");
  });

  it("says nothing for an ordinary enabled entity block whose fields are painted", () => {
    const entry = makeSensorEntry({ key: "temperature" });
    const spoken = JSON.stringify(
      renderNestedField(
        entry,
        ["temperature"],
        makeRenderCtx({ temperature: { name: "Temp" } })
      )
    );
    expect(spoken).not.toContain("device.enabled_block_sets");
  });

  it("masks a secure child's value in the summary of what a block holds", () => {
    const entry = makeSensorEntry({
      key: "auth",
      platform_type: null,
      config_entries: [
        makeConfigEntry({ key: "username", label: "Username", default_value: "admin" }),
        makeConfigEntry({
          key: "password",
          label: "Password",
          type: ConfigEntryType.SECURE_STRING,
        }),
        // Declared, but typed as a plain string: the spelling still masks it.
        makeConfigEntry({ key: "ap_password", label: "AP password" }),
      ],
    });
    const spoken = JSON.stringify(
      renderNestedField(
        entry,
        ["auth"],
        makeRenderCtx(
          {
            auth: {
              username: "admin",
              password: "hunter2",
              ota_password: 's3cret # tail"quoted',
              ap_password: "0pen",
            },
          },
          {
            overrides: {
              filterRenderable: () => [],
              requiredGroups: [{ kind: "at_least_one", keys: ["auth"] }],
              localize: (key: string, params?: Record<string, unknown>) =>
                params?.values ? `${key}|${String(params.values)}` : key,
            },
          }
        )
      )
    );
    expect(spoken).toContain("Username: admin");
    expect(spoken).toContain("Password: ••••••");
    expect(spoken).not.toContain("hunter2");
    // A credential under a key the catalog does not declare is masked too.
    expect(spoken).toContain("ota_password: ••••••");
    expect(spoken).not.toContain("s3cret");
    // A comment character or a quote in the value can't leak its tail.
    expect(spoken).not.toContain("tail");
    expect(spoken).toContain("AP password: ••••••");
    expect(spoken).not.toContain("0pen");
  });

  it("masks a key that is only a credential under its parent block", () => {
    // ``key:`` is a secret under ``encryption:``; the masker needs that parent.
    const entry = makeSensorEntry({
      key: "encryption",
      platform_type: null,
      config_entries: [makeConfigEntry({ key: "mode", default_value: "noise" })],
    });
    const spoken = JSON.stringify(
      renderNestedField(
        entry,
        ["encryption"],
        makeRenderCtx(
          { encryption: { mode: "noise", key: "c2VjcmV0" } },
          {
            overrides: {
              filterRenderable: () => [],
              requiredGroups: [{ kind: "at_least_one", keys: ["encryption"] }],
              localize: (key: string, params?: Record<string, unknown>) =>
                params?.values ? `${key}|${String(params.values)}` : key,
            },
          }
        )
      )
    );
    expect(spoken).toContain("key: ••••••");
    expect(spoken).not.toContain("c2VjcmV0");
  });

  it("drops the disclosure button from a block with no field to expand", () => {
    const entry = makeSensorEntry({ key: "pwm" });
    const buttons = (overrides: Partial<RenderCtx>) =>
      findElementBindings(
        renderNestedField(entry, ["pwm"], makeRenderCtx({}, { overrides })),
        "button"
      );
    expect(buttons({})).toHaveLength(1);
    expect(buttons({ filterRenderable: () => [] })).toHaveLength(0);
  });

  it("writes no field when the schema offers neither a name nor an id", () => {
    // A light's ``initial_state`` has only colour/brightness fields; it
    // persists once the user sets one, and must not get an invalid ``name:``.
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry: makeInitialStateEntry(),
      path: ["initial_state"],
      key: "initial_state",
      isOpen: false,
      checked: true,
      label: "Initial",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["initial_state"], undefined);
    expect(ctx.toggleNested).toHaveBeenCalledWith("initial_state");
  });

  it("re-emits an already-open identity-less group so the switch walks back", () => {
    // Nothing valid to write and no expand to trigger a re-render, so the
    // switch would otherwise read "on" over an absent group indefinitely.
    // The no-op emit has to hand the host a *new* values object or nothing
    // invalidates — pin that, not just the call, so a future
    // identity-preserving fast path in setIn fails here instead of silently
    // stranding the switch on.
    let values: Record<string, unknown> = {};
    const entry = makeInitialStateEntry();
    const ctx = makeRenderCtx(
      {},
      {
        overrides: {
          emitChange: vi.fn((path: string[], value: unknown) => {
            values = setIn(values, path, value);
          }),
          getAt: (path: string[]) => getIn(values, path),
        },
      }
    );
    const before = values;
    onEnableToggle({
      entry,
      path: ["initial_state"],
      key: "initial_state",
      isOpen: true,
      checked: true,
      label: "Initial",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["initial_state"], undefined);
    expect(values).not.toBe(before);
    expect(ctx.toggleNested).not.toHaveBeenCalled();
    // Nothing landed, so the re-render paints the switch off.
    const [sw] = switchesOf(renderNestedField(entry, ["initial_state"], ctx));
    expect(sw[".checked"]).toBe(false);
  });

  it("prefers the name over a declaring id when the schema has both", () => {
    const entry = makeSensorEntry({
      config_entries: [
        makeConfigEntry({ key: "name", type: ConfigEntryType.STRING }),
        makeConfigEntry({ key: "id", type: ConfigEntryType.ID }),
      ],
    });
    const ctx = makeRenderCtx({});
    onEnableToggle({
      entry,
      path: ["min_free"],
      key: "min_free",
      isOpen: false,
      checked: true,
      label: "Min Free",
      ctx,
    });
    expect(ctx.emitChange).toHaveBeenCalledWith(["min_free", "name"], "Min Free");
    expect(ctx.emitChange).not.toHaveBeenCalledWith(["min_free", "id"], "min_free_1");
  });
});
