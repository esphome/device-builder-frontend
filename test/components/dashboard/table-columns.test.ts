/**
 * @vitest-environment happy-dom
 *
 * Pins the #1038 fix: every column renders the same "no data" placeholder
 * (muted proportional em dash), instead of embedding the dash in a
 * column's value font where monospace made it render as a narrow,
 * hyphen-looking glyph. Populated cells keep their own font.
 */
import { type TemplateResult } from "lit";
import { describe, expect, it } from "vitest";
import { clickCollect, identityLocalize, renderInto } from "../../_dom.js";
import { DeviceState } from "../../../src/api/types/devices.js";
import {
  createDeviceColumns,
  type DeviceRow,
} from "../../../src/components/dashboard/table-columns.js";
import type { DeviceCellContext } from "../../../src/components/dashboard/table-features.js";

const columns = createDeviceColumns(identityLocalize);

function columnByKey(key: string) {
  const col = columns.find((c) => "accessorKey" in c && c.accessorKey === key);
  if (!col?.cell || typeof col.cell !== "function") {
    throw new Error(`no cell renderer for column ${key}`);
  }
  return col.cell;
}

function renderCell(key: string, value: unknown, device: object = {}): TemplateResult {
  const cell = columnByKey(key);
  // The data columns read info.getValue() and the row's device; a minimal stub suffices.
  const info = {
    getValue: () => value,
    row: { original: { _device: device } },
  } as unknown as DeviceCellContext;
  return cell(info) as TemplateResult;
}

// Flatten a TemplateResult's static strings AND interpolated values so the
// assertions hold whether the class is a static literal or a binding.
function rendered(t: TemplateResult): string {
  const { strings, values } = t;
  return strings.reduce(
    (acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ""),
    ""
  );
}

function renderActionsCell(rowOverrides: Partial<DeviceRow> = {}): TemplateResult {
  const col = columns.find((c) => "id" in c && c.id === "actions");
  if (!col?.cell || typeof col.cell !== "function") {
    throw new Error("no cell renderer for actions column");
  }
  const row = {
    busy: false,
    showUpdate: false,
    showOtaUpdate: false,
    showModified: false,
    _device: {
      web_port: null,
      current_version: "",
      runtime_state: { deployed_version: "" },
    },
    ...rowOverrides,
  } as unknown as DeviceRow;
  const info = { row: { original: row } } as unknown as DeviceCellContext;
  return col.cell(info) as TemplateResult;
}

const DATA_COLUMNS = ["address", "ip", "version", "comment", "area", "mac_address"];

describe("device table empty-cell placeholder (#1038)", () => {
  for (const key of DATA_COLUMNS) {
    it(`${key}: empty renders the shared muted placeholder, not the value font`, () => {
      const html = rendered(renderCell(key, ""));
      expect(html).toContain("cell-muted");
      expect(html).toContain("—");
      // The placeholder must not inherit the column's value font.
      expect(html).not.toContain("cell-mono");
      expect(html).not.toContain("cell-comment");
    });
  }

  it("labels: empty renders the shared muted placeholder", () => {
    const html = rendered(renderCell("labels", []));
    expect(html).toContain("cell-muted");
    expect(html).toContain("—");
  });

  it("network: empty renders the shared muted placeholder", () => {
    const html = rendered(renderCell("network", ""));
    expect(html).toContain("cell-muted");
    expect(html).toContain("—");
    expect(html).not.toContain("cell-badge");
  });

  it("network: a populated value keeps the badge font, raw wire spelling", () => {
    const html = rendered(renderCell("network", "ethernet"));
    expect(html).toContain("cell-badge");
    expect(html).toContain("ethernet");
  });

  it("keeps the monospace value font when a value is present", () => {
    const html = rendered(renderCell("ip", "192.168.1.42"));
    expect(html).toContain("cell-mono");
    expect(html).toContain("192.168.1.42");
  });
});

describe("device table status dot with name_add_mac_suffix", () => {
  const statusCell = (
    state: DeviceState,
    nameAddMacSuffix: boolean,
    loadedIntegrations: string[] = []
  ) => {
    const info = {
      getValue: () => state,
      row: {
        original: {
          busy: false,
          recentJob: null,
          _device: {
            name_add_mac_suffix: nameAddMacSuffix,
            loaded_integrations: loadedIntegrations,
          },
        },
      },
    } as unknown as DeviceCellContext;
    return rendered(columnByKey("status")(info) as TemplateResult);
  };

  it("shows the untracked dot instead of an offline/unknown verdict", () => {
    for (const state of [DeviceState.OFFLINE, DeviceState.UNKNOWN]) {
      const html = statusCell(state, true);
      expect(html).toContain("status-dot untracked");
      expect(html).toContain("dashboard.status_untracked_tooltip");
      expect(html).not.toContain("table_status_offline");
    }
  });

  it("renders an empty status cell for a no-network device, even when flagged", () => {
    for (const state of [DeviceState.OFFLINE, DeviceState.UNKNOWN]) {
      const html = statusCell(state, true, ["api"]);
      expect(html).toContain("cell-status");
      expect(html).not.toContain("status-dot");
      expect(html).not.toContain("role=");
      expect(html).not.toContain("title=");
    }
  });

  it("keeps a real ONLINE verdict for a no-network device", () => {
    expect(statusCell(DeviceState.ONLINE, false, ["api"])).toContain(
      "dashboard.table_status_online"
    );
  });

  it("keeps a real ONLINE verdict and the plain dots without the flag", () => {
    expect(statusCell(DeviceState.ONLINE, true)).toContain(
      "dashboard.table_status_online"
    );
    expect(statusCell(DeviceState.OFFLINE, false)).toContain(
      "dashboard.table_status_offline"
    );
  });
});

describe("device table actions", () => {
  it("renders the edit pencil with the accent (action) color", () => {
    const container = renderInto(renderActionsCell());
    const edit = container.querySelector(".cell-action-btn--edit");
    expect(edit).not.toBeNull();
    expect(edit?.classList.contains("cell-action-btn--accent")).toBe(true);
  });
});

function clickInstallAction(container: HTMLElement): {
  fired: string[];
  details: unknown[];
} {
  const btn = container.querySelector<HTMLButtonElement>(".cell-action-btn--install");
  expect(btn).not.toBeNull();
  expect(btn!.disabled).toBe(false);
  const fired: string[] = [];
  const details: unknown[] = [];
  for (const name of ["show-progress", "install-device", "update-device"]) {
    container.addEventListener(name, (e) => {
      fired.push(name);
      details.push((e as CustomEvent).detail);
    });
  }
  btn!.click();
  return { fired, details };
}

describe("device table busy install/update actions", () => {
  it("busy install button stays enabled and dispatches show-progress for its own device", () => {
    const device = {
      web_port: null,
      current_version: "",
      runtime_state: { deployed_version: "" },
    } as unknown as DeviceRow["_device"];
    const container = renderInto(
      renderActionsCell({ busy: true, showModified: true, _device: device })
    );
    const { fired, details } = clickInstallAction(container);
    expect(fired).toEqual(["show-progress"]);
    // The event carries the row's own device, so with several jobs running
    // the dashboard opens this row's job, not another device's.
    expect(details[0]).toBe(device);
  });

  it("busy update button stays enabled and dispatches show-progress", () => {
    const container = renderInto(renderActionsCell({ busy: true, showOtaUpdate: true }));
    expect(clickInstallAction(container).fired).toEqual(["show-progress"]);
  });

  it("busy row keeps Edit clickable", () => {
    // Edit only navigates; the editor is designed for mid-job use (#1196).
    const container = renderInto(renderActionsCell({ busy: true }));
    expect(
      container.querySelector<HTMLButtonElement>(".cell-action-btn--edit")!.disabled
    ).toBe(false);
  });

  it("idle install button dispatches install-device", () => {
    const container = renderInto(renderActionsCell({ busy: false, showModified: true }));
    expect(clickInstallAction(container).fired).toEqual(["install-device"]);
  });

  it("idle update button dispatches update-device", () => {
    const container = renderInto(
      renderActionsCell({
        busy: false,
        showOtaUpdate: true,
        _device: {
          web_port: null,
          current_version: "2026.6.0",
          runtime_state: { deployed_version: "2026.5.0" },
        } as unknown as DeviceRow["_device"],
      })
    );
    expect(clickInstallAction(container).fired).toEqual(["update-device"]);
  });
});

function renderNameCell(
  rowOverrides: Partial<DeviceRow> = {},
  selectMode = false
): TemplateResult {
  const cols = selectMode ? createDeviceColumns(identityLocalize, true) : columns;
  const col = cols.find((c) => "accessorKey" in c && c.accessorKey === "name");
  if (!col?.cell || typeof col.cell !== "function") {
    throw new Error("no cell renderer for name column");
  }
  const row = {
    name: "kitchen",
    friendly_name: "Kitchen",
    showModified: false,
    showUpdate: false,
    showOtaUpdate: false,
    hasPendingChanges: false,
    api_enabled: false,
    api_encrypted: false,
    api_encryption_active: null,
    _device: { web_port: null },
    ...rowOverrides,
  } as unknown as DeviceRow;
  const info = { row: { original: row } } as unknown as DeviceCellContext;
  return col.cell(info) as TemplateResult;
}

describe("name-cell migration dot", () => {
  it("deep-links to the editor and stops the row click", () => {
    const device = { web_port: null, migration_available: true };
    const container = renderInto(
      renderNameCell({ _device: device } as unknown as Partial<DeviceRow>)
    );
    const btn = container.querySelector<HTMLButtonElement>(
      "button.cell-indicator--migration"
    );
    expect(btn).not.toBeNull();
    let detail: unknown;
    let rowClicked = false;
    container.addEventListener("open-config-migration", (e) => {
      detail = (e as CustomEvent).detail;
    });
    container.addEventListener("click", () => {
      rowClicked = true;
    });
    btn!.click();
    expect(detail).toBe(device);
    expect(rowClicked).toBe(false);
  });

  it("renders passive while selecting", () => {
    const container = renderInto(
      renderNameCell(
        {
          _device: { web_port: null, migration_available: true },
        } as unknown as Partial<DeviceRow>,
        true
      )
    );
    expect(container.querySelector("button.cell-indicator--migration")).toBeNull();
    expect(container.querySelector("span.cell-indicator--migration")).not.toBeNull();
  });

  it("hides by default", () => {
    const hidden = renderInto(renderNameCell());
    expect(hidden.querySelector(".cell-indicator--migration")).toBeNull();
  });
});

// The encryption lock reads the raw has_pending_changes, the modified dot reads
// the mDNS-gated flag — so for an mDNS-dark, hash-pending, encrypted device the
// table agrees with the drawer's raw-flag badge instead of diverging (#1037).
describe("name-cell encryption indicator uses the raw pending flag", () => {
  it("shows encryption-pending but hides the modified dot when the gate is off", () => {
    const container = renderInto(
      renderNameCell({
        hasPendingChanges: true, // raw: local edit not yet flashed
        showModified: false, // gated off: mDNS dark + hash-driven pending
        api_enabled: true,
        api_encrypted: true,
        api_encryption_active: null,
      })
    );
    expect(container.querySelector(".cell-encryption")).not.toBeNull();
    expect(container.querySelector(".cell-indicator--modified")).toBeNull();
  });
});

describe("name-cell encryption deep-link", () => {
  it("plaintext renders a button that deep-links and stops the row click", () => {
    const device = { configuration: "kitchen.yaml" } as unknown as DeviceRow["_device"];
    const container = renderInto(
      renderNameCell({
        api_enabled: true,
        api_encrypted: false,
        api_encryption_active: null,
        _device: device,
      })
    );
    const btn = container.querySelector<HTMLButtonElement>("button.cell-encryption");
    expect(btn).not.toBeNull();
    // The accessible name carries the warning plus the action.
    expect(btn!.getAttribute("aria-label")).toBe(
      "dashboard.table_status_unencrypted_action_tooltip"
    );
    let detail: unknown;
    container.addEventListener("open-encryption-settings", (e) => {
      detail = (e as CustomEvent).detail;
    });
    // stopPropagation keeps the row's own click (row-click → drawer) from firing.
    expect(clickCollect(container, btn!, ["open-encryption-settings", "click"])).toEqual([
      "open-encryption-settings",
    ]);
    expect(detail).toBe(device);
  });

  it("pending stays a passive icon (encryption already configured)", () => {
    const container = renderInto(
      renderNameCell({
        api_enabled: true,
        api_encrypted: true,
        api_encryption_active: null,
        hasPendingChanges: true,
      })
    );
    expect(container.querySelector("button.cell-encryption")).toBeNull();
    expect(container.querySelector("wa-icon.cell-encryption")).not.toBeNull();
  });
});

describe("device table config column", () => {
  it("shows a nested configuration's file name with the full path as its title", () => {
    const cell = renderInto(renderCell("config", "devices/lights/desk.yaml"));
    const span = cell.querySelector<HTMLElement>(".cell-config")!;
    expect(span.textContent).toMatch(/^desk\.yaml\s+devices\/lights$/);
    expect(span.querySelector(".config-folder")?.textContent).toBe("devices/lights");
    expect(span.title).toBe("devices/lights/desk.yaml");
  });

  it("shows a top-level configuration's file name alone", () => {
    const cell = renderInto(renderCell("config", "kitchen.yaml"));
    const span = cell.querySelector<HTMLElement>(".cell-config")!;
    expect(span.textContent).toBe("kitchen.yaml");
    expect(span.querySelector(".config-folder")).toBeNull();
  });

  it("flags a device with a load error, the error as its label", () => {
    const error = "kitchen.yaml shares its file name with devices/kitchen.yaml";
    const cell = renderInto(renderCell("config", "kitchen.yaml", { load_error: error }));
    const icon = cell.querySelector<HTMLElement>(".cell-load-error")!;
    expect(icon.getAttribute("aria-label")).toBe(error);
    expect(icon.title).toBe(error);
  });

  it("shows no load error icon when the device has none", () => {
    const cell = renderInto(renderCell("config", "kitchen.yaml", { load_error: "" }));
    expect(cell.querySelector(".cell-load-error")).toBeNull();
  });

  it("sorts by the file name, the folder only breaking ties", () => {
    const col = columns.find((c) => "accessorKey" in c && c.accessorKey === "config")!;
    const sortFn = (col as unknown as { sortFn: (a: unknown, b: unknown) => number })
      .sortFn;
    const row = (config: string) => ({ original: { config } });
    const sorted = [
      "devices/lights/zeta.yaml",
      "devices/b/desk.yaml",
      "alpha.yaml",
      "devices/a/desk.yaml",
    ]
      .map(row)
      .sort(sortFn)
      .map((r) => r.original.config);
    expect(sorted).toEqual([
      "alpha.yaml",
      "devices/a/desk.yaml",
      "devices/b/desk.yaml",
      "devices/lights/zeta.yaml",
    ]);
  });
});
