/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@home-assistant/webawesome/dist/components/dialog/dialog.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/icon/icon.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/spinner/spinner.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/button/button.js", () => ({}));
vi.mock(
  "@home-assistant/webawesome/dist/components/button-group/button-group.js",
  () => ({})
);
vi.mock("@home-assistant/webawesome/dist/components/dropdown/dropdown.js", () => ({}));
vi.mock(
  "@home-assistant/webawesome/dist/components/dropdown-item/dropdown-item.js",
  () => ({})
);
vi.mock("../../src/util/notify.js", () => ({
  notifyError: vi.fn(),
  notifySuccess: vi.fn(),
}));
vi.mock("../../src/util/copy-to-clipboard.js", () => ({
  copyToClipboard: vi.fn().mockResolvedValue(true),
}));
vi.mock("../../src/util/download-text.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/util/download-text.js")>();
  return { ...actual, downloadBlob: vi.fn() };
});

import { identityLocalize } from "../_dom.js";
import type { ESPHomeAPI } from "../../src/api/index.js";
import type { FirmwareRepositoryRecord } from "../../src/api/types/firmware-repository.js";
import { ESPHomeFirmwareRepositoryDialog } from "../../src/components/firmware-repository/esphome-firmware-repository-dialog.js";
import { copyToClipboard } from "../../src/util/copy-to-clipboard.js";
import { downloadBlob } from "../../src/util/download-text.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

const saved: FirmwareRepositoryRecord = {
  device: "kitchen",
  version: "1.0.0",
  summary: "First stable release",
  compiled_at: "2026-01-15T12:00:00Z",
  esphome_version: "2026.11.0",
  status: "saved",
  yaml: "kitchen/1.0.0.yaml",
  bin: "kitchen/1.0.0.bin",
  md5: "0123456789abcdef0123456789abcdef",
  saved_at: "2026-11-08T00:00:00Z",
};

async function settle(el: ESPHomeFirmwareRepositoryDialog): Promise<void> {
  await Promise.resolve();
  await el.updateComplete;
  const form = el.shadowRoot!.querySelector("esphome-firmware-repository-save-form");
  if (form)
    await (form as HTMLElement & { updateComplete: Promise<boolean> }).updateComplete;
  await Promise.resolve();
  await el.updateComplete;
  await Promise.all(
    Array.from(
      el.shadowRoot!.querySelectorAll("esphome-firmware-repository-record"),
      (record) =>
        (record as HTMLElement & { updateComplete: Promise<boolean> }).updateComplete
    )
  );
}

function saveFormRoot(el: ESPHomeFirmwareRepositoryDialog): ShadowRoot {
  return el.shadowRoot!.querySelector("esphome-firmware-repository-save-form")!
    .shadowRoot!;
}

function recordRoots(el: ESPHomeFirmwareRepositoryDialog): ShadowRoot[] {
  return Array.from(
    el.shadowRoot!.querySelectorAll("esphome-firmware-repository-record"),
    (record) => record.shadowRoot!
  );
}

function selectArtifactMenu(
  el: ESPHomeFirmwareRepositoryDialog,
  dropdownIndex: number,
  value: string
): void {
  const dropdown = recordRoots(el)[0].querySelectorAll("wa-dropdown.artifact-dropdown")[
    dropdownIndex
  ];
  const item = dropdown.querySelector(`wa-dropdown-item[value="${value}"]`)!;
  dropdown.dispatchEvent(
    new CustomEvent("wa-select", { bubbles: true, composed: true, detail: { item } })
  );
}

describe("esphome-firmware-repository-dialog", () => {
  it("collapses summaries and opens only safe release URLs from the menu", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const api = {
      firmwareRepositoryList: vi.fn().mockResolvedValue([
        { ...saved, release_url: "https://example.com/releases/1.0.0" },
        { ...saved, version: "2.0.0", summary: "Second release", release_url: null },
        {
          ...saved,
          version: "3.0.0",
          summary: "Unsafe link",
          release_url: "javascript:alert(1)",
        },
      ]),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.open("kitchen.yaml");
    await settle(el);

    const records = recordRoots(el);
    const first = records.find(
      (record) => record.querySelector("h3")?.textContent === "1.0.0"
    )!;
    const second = records.find(
      (record) => record.querySelector("h3")?.textContent === "2.0.0"
    )!;
    const third = records.find(
      (record) => record.querySelector("h3")?.textContent === "3.0.0"
    )!;
    expect(first.querySelector(".record-summary")?.textContent).toBe(
      "First stable release"
    );
    const details = first.querySelector<HTMLDetailsElement>(".record-details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe(
      "firmware_repository.summary_label"
    );
    details.querySelector<HTMLElement>("summary")!.click();
    expect(details.open).toBe(true);
    const menu = first.querySelector("wa-dropdown.version-actions")!;
    const item = menu.querySelector('wa-dropdown-item[value="release-notes"]')!;
    expect(item.textContent).toContain("layout.release_notes");
    menu.dispatchEvent(
      new CustomEvent("wa-select", { bubbles: true, composed: true, detail: { item } })
    );
    expect(open).toHaveBeenCalledWith(
      "https://example.com/releases/1.0.0",
      "_blank",
      "noopener,noreferrer"
    );
    expect(second.querySelector(".record-summary")?.textContent).toBe("Second release");
    expect(second.querySelector('wa-dropdown-item[value="release-notes"]')).toBeNull();
    expect(third.querySelector('wa-dropdown-item[value="release-notes"]')).toBeNull();
    open.mockRestore();
  });

  it("submits a required summary and optional release URL when saving a build", async () => {
    const savedRecord = { ...saved, summary: "First stable release" };
    const api = {
      firmwareRepositorySave: vi.fn().mockResolvedValue(savedRecord),
      firmwareRepositoryList: vi.fn().mockResolvedValue([savedRecord]),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.openSave("kitchen.yaml");
    await settle(el);
    const summary =
      saveFormRoot(el).querySelector<HTMLTextAreaElement>("#repository-summary")!;
    const releaseUrl = saveFormRoot(el).querySelector<HTMLInputElement>(
      "#repository-release-url"
    )!;
    summary.value = "  First stable release  ";
    summary.dispatchEvent(new Event("input", { bubbles: true }));
    expect(summary.required).toBe(true);
    releaseUrl.value = "  https://example.com/releases/1.0.0  ";
    releaseUrl.dispatchEvent(new Event("input", { bubbles: true }));
    saveFormRoot(el)
      .querySelector<HTMLFormElement>(".save-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(el);

    expect(api.firmwareRepositorySave).toHaveBeenCalledWith("kitchen.yaml", {
      summary: "First stable release",
      release_url: "https://example.com/releases/1.0.0",
    });
    expect(api.firmwareRepositoryList).toHaveBeenCalledTimes(1);
    expect(
      el.shadowRoot!.querySelector("esphome-firmware-repository-save-form")
    ).toBeNull();
  });

  it("allows saving with a summary and an empty optional release URL", async () => {
    const api = {
      firmwareRepositorySave: vi.fn().mockResolvedValue(saved),
      firmwareRepositoryList: vi.fn().mockResolvedValue([saved]),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.openSave("kitchen.yaml");
    await settle(el);
    const summary =
      saveFormRoot(el).querySelector<HTMLTextAreaElement>("#repository-summary")!;
    summary.value = "Required summary";
    summary.dispatchEvent(new Event("input", { bubbles: true }));
    saveFormRoot(el)
      .querySelector<HTMLFormElement>(".save-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(el);

    expect(api.firmwareRepositorySave).toHaveBeenCalledWith("kitchen.yaml", {
      summary: "Required summary",
    });
  });

  it("rejects an empty or whitespace-only summary without saving", async () => {
    const api = { firmwareRepositorySave: vi.fn() };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.openSave("kitchen.yaml");
    await settle(el);
    const summary =
      saveFormRoot(el).querySelector<HTMLTextAreaElement>("#repository-summary")!;
    summary.value = "   ";
    summary.dispatchEvent(new Event("input", { bubbles: true }));
    saveFormRoot(el)
      .querySelector<HTMLFormElement>(".save-form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle(el);

    expect(api.firmwareRepositorySave).not.toHaveBeenCalled();
    expect(saveFormRoot(el).querySelector('[role="alert"]')!.textContent).toContain(
      "firmware_repository.summary_required"
    );
  });

  it("uses the firmware friendly name as the dialog title", async () => {
    const api = {
      firmwareRepositoryList: vi
        .fn()
        .mockResolvedValue([{ ...saved, friendly_name: "Kitchen Lights" }]),
    };
    const localize = vi.fn(identityLocalize);
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: localize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);

    expect(
      (
        el.shadowRoot!.querySelector("esphome-base-dialog") as HTMLElement & {
          label: string;
        }
      ).label
    ).toBe("firmware_repository.dialog_title");
    expect(localize).toHaveBeenCalledWith("firmware_repository.dialog_title", {
      device: "Kitchen Lights",
    });
  });

  it("uses esphome_name when friendly_name is not available", async () => {
    const api = {
      firmwareRepositoryList: vi
        .fn()
        .mockResolvedValue([{ ...saved, esphome_name: "Kitchen ESPHome" }]),
    };
    const localize = vi.fn(identityLocalize);
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: localize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);

    expect(localize).toHaveBeenCalledWith("firmware_repository.dialog_title", {
      device: "Kitchen ESPHome",
    });
  });

  it("shows selected device versions newest first under one heading", async () => {
    const secondKitchenVersion = {
      ...saved,
      version: "2.0.0",
      compiled_at: "2026-04-15T12:00:00Z",
      esphome_version: "2.0.0",
      yaml: "kitchen/2.0.0.yaml",
      bin: "kitchen/2.0.0.bin",
    };
    const versionWithoutEsphome: FirmwareRepositoryRecord = {
      ...saved,
      version: "3.0.0",
      compiled_at: null,
      saved_at: "2026-11-08T00:00:00Z",
      esphome_version: undefined,
      yaml: "kitchen/3.0.0.yaml",
      bin: "kitchen/3.0.0.bin",
    };
    const tenthKitchenVersion: FirmwareRepositoryRecord = {
      ...saved,
      version: "10.0.0",
      compiled_at: "2026-02-15T12:00:00Z",
      esphome_version: "10.0.0",
      yaml: "kitchen/10.0.0.yaml",
      bin: "kitchen/10.0.0.bin",
    };
    const garage = {
      ...saved,
      device: "garage",
      yaml: "garage/1.0.0.yaml",
      bin: "garage/1.0.0.bin",
    };
    const api = {
      firmwareRepositoryList: vi
        .fn()
        .mockResolvedValue([
          saved,
          secondKitchenVersion,
          versionWithoutEsphome,
          garage,
          tenthKitchenVersion,
        ]),
    };
    const localize = vi.fn(identityLocalize);
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: localize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);

    expect(
      (
        el.shadowRoot!.querySelector("esphome-base-dialog") as HTMLElement & {
          label: string;
        }
      ).label
    ).toBe("firmware_repository.dialog_title");
    expect(localize).toHaveBeenCalledWith("firmware_repository.dialog_title", {
      device: "Dashboard Kitchen",
    });
    expect(
      recordRoots(el).map((root) => root.querySelector("h3")?.textContent?.trim())
    ).toEqual(["2.0.0", "10.0.0", "1.0.0", "3.0.0"]);
    expect(
      recordRoots(el)[0].querySelector(".version-menu-btn")!.closest(".record-heading")
    ).not.toBeNull();
    expect(
      recordRoots(el).flatMap((root) =>
        Array.from(root.querySelectorAll(".esphome-version"))
      )
    ).toHaveLength(1);
    expect(
      recordRoots(el)[0].querySelector(".record .artifact-type")!.textContent
    ).toContain("firmware_repository.artifact_legacy");
    expect(
      recordRoots(el).flatMap((root) =>
        Array.from(root.querySelectorAll(".esphome-version"))
      )[0].textContent
    ).toContain("firmware_repository.esphome_version");
    expect(
      el.shadowRoot!.querySelector('[title="firmware_repository.refresh"]')
    ).toBeNull();
  });

  it("shows available firmware types as labels between ESPHome version and status", async () => {
    const api = {
      firmwareRepositoryList: vi.fn().mockResolvedValue([
        {
          ...saved,
          ota_bin: "kitchen/1.0.0-ota.bin",
          ota_md5: "ota-md5",
          factory_bin: "kitchen/1.0.0-factory.bin",
          factory_md5: "factory-md5",
        },
      ]),
      firmwareRepositoryDownload: vi.fn(async () => ({
        blob: new Blob(["md5"]),
        filename: "kitchen-1.0.0.md5",
      })),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);
    const root = recordRoots(el)[0];

    expect(
      Array.from(root.querySelector(".record-heading")!.children)
        .filter((child) => !child.classList.contains("version-actions"))
        .map((child) => child.textContent?.trim())
    ).toEqual([
      "1.0.0",
      "firmware_repository.esphome_version",
      "firmware_repository.artifact_ota",
      "firmware_repository.artifact_factory",
      "firmware_repository.status_saved",
    ]);
    expect(root.querySelectorAll(".artifact-type")).toHaveLength(2);
    expect(root.querySelectorAll(".artifact-download-main")).toHaveLength(2);
    expect(root.querySelectorAll("wa-button-group.artifact-split-btn")).toHaveLength(2);
    expect(root.querySelector(".artifact-label")).toBeNull();

    const artifactMenuTriggers = root.querySelectorAll(
      'wa-button[slot="trigger"][with-caret]'
    );
    expect(artifactMenuTriggers).toHaveLength(2);
    expect(
      Array.from(
        root
          .querySelectorAll("wa-dropdown.artifact-dropdown")[0]
          .querySelectorAll("wa-dropdown-item"),
        (item) => item.textContent?.trim()
      )
    ).toEqual(["firmware.copy_md5", "firmware.download_md5"]);
    selectArtifactMenu(el, 0, "download-md5");
    await settle(el);
    expect(api.firmwareRepositoryDownload).toHaveBeenLastCalledWith(
      "kitchen",
      "1.0.0",
      "md5",
      "ota"
    );

    selectArtifactMenu(el, 1, "download-md5");
    await settle(el);
    expect(api.firmwareRepositoryDownload).toHaveBeenLastCalledWith(
      "kitchen",
      "1.0.0",
      "md5",
      "factory"
    );
  });
  it("uses a dropdown for single-version actions", async () => {
    const api = { firmwareRepositoryList: vi.fn().mockResolvedValue([saved]) };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);
    expect(el.shadowRoot!.querySelector(".record-list--single")).not.toBeNull();

    const menu = recordRoots(el)[0].querySelector<HTMLElement>(
      "wa-dropdown.version-actions"
    )!;
    expect(menu.getAttribute("placement")).toBe("bottom-end");
    expect(
      Array.from(menu.querySelectorAll("wa-dropdown-item"), (item) =>
        item.textContent?.trim()
      )
    ).toEqual(["firmware_repository.publish", "firmware_repository.delete"]);
    const confirm = el.shadowRoot!.querySelector("#delete-confirm") as HTMLElement & {
      open: () => void;
    };
    const open = vi.spyOn(confirm, "open");
    const item = menu.querySelector('wa-dropdown-item[value="delete"]')!;
    menu.dispatchEvent(
      new CustomEvent("wa-select", { bubbles: true, composed: true, detail: { item } })
    );
    expect(open).toHaveBeenCalledOnce();
  });

  it("copies MD5 and downloads YAML, BIN, and MD5 through the repository route", async () => {
    const api = {
      firmwareRepositoryList: vi.fn().mockResolvedValue([saved]),
      firmwareRepositoryDownload: vi.fn(
        async (_device: string, _version: string, file: string) => ({
          blob: new Blob([`${file} contents`]),
          filename: file === "md5" ? "kitchen-1.0.0.bin.md5" : `kitchen-1.0.0.${file}`,
        })
      ),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);
    const root = recordRoots(el)[0];
    expect(root.querySelector(".record")!.textContent).not.toContain(saved.yaml);
    expect(root.querySelector(".record")!.textContent).not.toContain(saved.bin);
    expect(
      root.querySelector('[title="firmware_repository.download_yaml"]')
    ).not.toBeNull();
    expect(
      root.querySelector('[title="firmware_repository.download_bin"]')
    ).not.toBeNull();
    expect(root.querySelector(".checksum-row")).toBeNull();
    expect(root.querySelectorAll(".artifact-download-main")).toHaveLength(1);
    expect(root.querySelectorAll('wa-button[slot="trigger"][with-caret]')).toHaveLength(
      1
    );
    expect(root.querySelector(".record")!.textContent).not.toContain(saved.md5);
    selectArtifactMenu(el, 0, "copy-md5");
    await settle(el);

    expect(copyToClipboard).toHaveBeenCalledWith(saved.md5);
    root
      .querySelector<HTMLButtonElement>('[title="firmware_repository.download_yaml"]')!
      .click();
    await settle(el);
    expect(api.firmwareRepositoryDownload).toHaveBeenLastCalledWith(
      "kitchen",
      "1.0.0",
      "yaml"
    );

    root
      .querySelector<HTMLButtonElement>('[title="firmware_repository.download_bin"]')!
      .click();
    await settle(el);
    expect(api.firmwareRepositoryDownload).toHaveBeenLastCalledWith(
      "kitchen",
      "1.0.0",
      "bin"
    );

    selectArtifactMenu(el, 0, "download-md5");
    await settle(el);
    expect(api.firmwareRepositoryDownload).toHaveBeenLastCalledWith(
      "kitchen",
      "1.0.0",
      "md5"
    );
    expect(downloadBlob).toHaveBeenCalledTimes(3);
  });

  it("publishes a version and refreshes the resulting statuses", async () => {
    const published = { ...saved, status: "published" as const };
    const api = {
      firmwareRepositoryList: vi
        .fn()
        .mockResolvedValueOnce([saved])
        .mockResolvedValueOnce([published]),
      firmwareRepositoryPublish: vi.fn().mockResolvedValue(published),
    };
    const el = new ESPHomeFirmwareRepositoryDialog();
    Object.assign(el as unknown as Record<string, unknown>, {
      _api: api as unknown as ESPHomeAPI,
      _localize: identityLocalize,
    });
    document.body.appendChild(el);

    el.open("configs/kitchen.yaml", "Dashboard Kitchen");
    await settle(el);
    expect(recordRoots(el)[0].querySelector(".record")!.textContent).toContain(
      "firmware_repository.status_saved"
    );

    const menu = recordRoots(el)[0].querySelector("wa-dropdown.version-actions")!;
    let menuItems = menu.querySelectorAll<HTMLElement>("wa-dropdown-item");
    expect(Array.from(menuItems, (item) => item.textContent?.trim())).toEqual([
      "firmware_repository.publish",
      "firmware_repository.delete",
    ]);
    menu.dispatchEvent(
      new CustomEvent("wa-select", {
        bubbles: true,
        composed: true,
        detail: { item: menuItems[0] },
      })
    );
    await settle(el);

    expect(api.firmwareRepositoryPublish).toHaveBeenCalledWith("kitchen", "1.0.0");
    expect(api.firmwareRepositoryList).toHaveBeenCalledTimes(2);
    expect(recordRoots(el)[0].querySelector(".record")!.textContent).toContain(
      "firmware_repository.status_published"
    );

    menuItems = recordRoots(el)[0].querySelectorAll<HTMLElement>(
      "wa-dropdown.version-actions wa-dropdown-item"
    );
    expect(Array.from(menuItems, (item) => item.textContent?.trim())).toEqual([
      "firmware_repository.delete",
    ]);
  });
});
