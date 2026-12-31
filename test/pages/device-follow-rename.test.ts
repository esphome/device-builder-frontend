// @vitest-environment happy-dom
/**
 * Pins that an open editor moves along when a rename of its device
 * finishes, and that it never does so over unsaved text or an open dialog.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import "./_mock-device-children.js";
vi.mock("../../src/components/device/board-reselect-dialog.js", () => ({}));
vi.mock("@home-assistant/webawesome/dist/components/dialog/dialog.js", () => ({}));

import toast from "sonner-js";

import { argsLocalize, deferred, flush, flushMicrotasks, mount } from "../_dom.js";
import { makeConfiguredDevice } from "../_make-configured-device.js";
import { makeFirmwareJob } from "../_make-firmware-job.js";
import type { ESPHomeAPI } from "../../src/api/index.js";
import type { ConfiguredDevice } from "../../src/api/types/devices.js";
import {
  type FirmwareJob,
  JobStatus,
  JobType,
} from "../../src/api/types/firmware-jobs.js";
import { ESPHomeBaseDialog } from "../../src/components/base-dialog.js";
import { ESPHomePageDevice } from "../../src/pages/device.js";
import { installLeaveGuardInterceptor, navigate } from "../../src/util/navigation.js";

interface PageView {
  _api: ESPHomeAPI;
  _localize: typeof argsLocalize;
  _devices: ConfiguredDevice[];
  _firmwareJobs: Map<string, FirmwareJob>;
  _yaml: string;
  _activeSection: {
    lastFlushFailed: boolean;
    flushPending: () => void | Promise<void>;
  } | null;
  _device: ConfiguredDevice | null;
  _saveYaml(): Promise<boolean>;
  _installAfterSave(run: () => void): Promise<void>;
}

type Page = HTMLElement & Pick<ESPHomePageDevice, "requestUpdate"> & PageView;

const OLD_URL = "/device/kitchen.yaml?section=wifi";
const NEW_URL = "/device/living.yaml?section=wifi";

const kitchen = makeConfiguredDevice();
const living = makeConfiguredDevice({ name: "living", configuration: "living.yaml" });
const porch = makeConfiguredDevice({ name: "porch", configuration: "porch.yaml" });

const rename = makeFirmwareJob({
  job_id: "rename",
  job_type: JobType.RENAME,
  status: JobStatus.COMPLETED,
  created_at: "2026-02-01T00:00:00Z",
  new_name: "living",
});

const jobMap = (...jobs: FirmwareJob[]) => new Map(jobs.map((j) => [j.job_id, j]));
const url = () => window.location.pathname + window.location.search;

async function mountPage(
  devices: ConfiguredDevice[],
  id = "kitchen.yaml"
): Promise<Page> {
  const page = (await mount(new ESPHomePageDevice(), {
    id,
    _api: {
      ready: Promise.resolve(),
      getConfig: vi.fn().mockResolvedValue("esphome:\n  name: kitchen\n"),
      getPreferences: vi.fn().mockResolvedValue({ navigator_visible: true }),
      validateYaml: vi.fn().mockResolvedValue({
        yaml_errors: [],
        validation_errors: [],
      }),
      updateConfig: vi.fn().mockResolvedValue(undefined),
    } as unknown as ESPHomeAPI,
    _localize: argsLocalize,
    _devices: devices,
  } as unknown as Partial<ESPHomePageDevice>)) as unknown as Page;
  // The router also needs a few microtasks to give the page its new id.
  const route = () =>
    void flushMicrotasks(8).then(() => {
      page.id = window.location.pathname.replace("/device/", "");
    });
  window.addEventListener("popstate", route);
  onTestFinished(() => window.removeEventListener("popstate", route));
  await flush();
  return page;
}

/** The rename finished: its job is done and only the new file is left. */
async function finishRename(page: Page): Promise<void> {
  page._devices = [living];
  page._firmwareJobs = jobMap(rename);
  await flush();
}

async function openDialog(): Promise<ESPHomeBaseDialog> {
  const dialog = await mount(new ESPHomeBaseDialog(), { open: true });
  dialog.addEventListener("after-hide", () => (dialog.open = false));
  return dialog;
}

function hide(dialog: ESPHomeBaseDialog): void {
  dialog
    .shadowRoot!.querySelector("wa-dialog")!
    .dispatchEvent(new Event("wa-after-hide", { bubbles: true, composed: true }));
}

describe("device page following a rename", () => {
  beforeEach(() => {
    installLeaveGuardInterceptor();
    window.history.replaceState(null, "", OLD_URL);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("moves to the new device once the rename has completed", async () => {
    const page = await mountPage([kitchen, porch]);
    const others = [
      makeFirmwareJob({
        ...rename,
        job_id: "older",
        created_at: "2026-01-01T00:00:00Z",
        new_name: "porch",
      }),
      makeFirmwareJob({
        ...rename,
        job_id: "other-device",
        configuration: "garage.yaml",
        created_at: "2026-03-01T00:00:00Z",
        new_name: "porch",
      }),
    ];
    const pushState = vi.spyOn(window.history, "pushState");
    const running = { ...rename, status: JobStatus.RUNNING };

    // The backend swaps the files just before it reports the job done.
    page._firmwareJobs = jobMap(...others, running);
    page._devices = [porch, living];
    await flush();
    expect(url()).toBe(OLD_URL);

    page._firmwareJobs = jobMap(...others, rename);
    await flush();
    expect(url()).toBe(NEW_URL);
    expect(pushState).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      "dashboard.action_friendly_name_success | living",
      expect.anything()
    );

    const again = { ...rename, job_id: "again", configuration: "living.yaml" };
    page._firmwareJobs = jobMap(...others, rename, { ...again, new_name: "porch" });
    page._devices = [porch];
    await flush();
    expect(url()).toBe("/device/porch.yaml?section=wifi");
  });

  it("finds the .yaml a .yml device is renamed to", async () => {
    window.history.replaceState(null, "", "/device/kitchen.yml");
    const page = await mountPage(
      [makeConfiguredDevice({ configuration: "kitchen.yml" })],
      "kitchen.yml"
    );
    page._devices = [living];
    page._firmwareJobs = jobMap({ ...rename, configuration: "kitchen.yml" });
    await flush();
    expect(url()).toBe("/device/living.yaml");
  });

  it("keeps unsaved text and moves once it is saved", async () => {
    const page = await mountPage([kitchen]);
    const write = deferred<void>();
    vi.mocked(page._api.updateConfig).mockReturnValue(write.promise as never);
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);
    expect(url()).toBe(OLD_URL);

    const saved = page._saveYaml();
    await flush();
    expect(page._api.updateConfig).toHaveBeenCalledWith("kitchen.yaml", page._yaml);
    expect(url()).toBe(OLD_URL);

    write.resolve();
    await saved;
    await flush();
    expect(url()).toBe(NEW_URL);
  });

  it("installs the renamed device when Install saves the text", async () => {
    const page = await mountPage([kitchen]);
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);

    let installed: string | undefined;
    await page._installAfterSave(() => (installed = page._device?.configuration));
    expect(installed).toBe("living.yaml");
  });

  it("waits with Install until an open dialog lets the page move", async () => {
    const page = await mountPage([kitchen]);
    const dialog = await openDialog();
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);

    const installed = vi.fn();
    const done = page._installAfterSave(() => installed(page._device?.configuration));
    await flush();
    expect(installed).not.toHaveBeenCalled();

    hide(dialog);
    await done;
    expect(installed).toHaveBeenCalledExactlyOnceWith("living.yaml");
  });

  it("drops a waiting Install when the user opens another device", async () => {
    const page = await mountPage([kitchen, porch]);
    const dialog = await openDialog();
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    page._devices = [living, porch];
    page._firmwareJobs = jobMap(rename);
    await flush();

    const installed = vi.fn();
    const done = page._installAfterSave(installed);
    await flush();
    await navigate("/device/porch.yaml");
    await flush();
    hide(dialog);
    await done;
    expect(url()).toBe("/device/porch.yaml");
    expect(installed).not.toHaveBeenCalled();
  });

  it("drops a waiting Install when the user goes back to a device it moved to", async () => {
    const page = await mountPage([kitchen, porch]);
    page._devices = [living, porch];
    page._firmwareJobs = jobMap(rename);
    await flush();
    expect(url()).toBe(NEW_URL);

    await navigate("/device/porch.yaml");
    await flush();
    const dialog = await openDialog();
    const other = { ...rename, job_id: "other", configuration: "porch.yaml" };
    page._devices = [living, makeConfiguredDevice({ configuration: "attic.yaml" })];
    page._firmwareJobs = jobMap(rename, { ...other, new_name: "attic" });
    await flush();

    const installed = vi.fn();
    const done = page._installAfterSave(installed);
    await flush();
    await navigate("/device/living.yaml");
    await flush();
    hide(dialog);
    await done;
    expect(installed).not.toHaveBeenCalled();
  });

  it("moves to the last name when the device was renamed again meanwhile", async () => {
    const page = await mountPage([kitchen]);
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);
    const again = {
      ...rename,
      job_id: "again",
      configuration: "living.yaml",
      created_at: "2026-02-02T00:00:00Z",
      new_name: "porch",
    };
    page._firmwareJobs = jobMap(rename, again);
    page._devices = [porch];
    await flush();
    expect(url()).toBe(OLD_URL);

    await page._saveYaml();
    await flush();
    expect(url()).toBe("/device/porch.yaml?section=wifi");
  });

  it("ignores what the new name was renamed to before", async () => {
    const page = await mountPage([kitchen, porch]);
    const before = {
      ...rename,
      job_id: "before",
      configuration: "living.yaml",
      created_at: "2026-01-01T00:00:00Z",
      new_name: "porch",
    };
    page._firmwareJobs = jobMap(before, rename);
    page._devices = [living, porch];
    await flush();
    expect(url()).toBe(NEW_URL);
  });

  it("keeps a section edit that failed to reach the text", async () => {
    const page = await mountPage([kitchen]);
    page._activeSection = { lastFlushFailed: true, flushPending: () => {} };
    await finishRename(page);
    expect(url()).toBe(OLD_URL);

    page._activeSection = { lastFlushFailed: false, flushPending: () => {} };
    page.requestUpdate();
    await flush();
    expect(url()).toBe(NEW_URL);
  });

  it("waits for an open dialog to close, even if that clears the task", async () => {
    const page = await mountPage([kitchen]);
    const dialog = await openDialog();
    await finishRename(page);
    page._firmwareJobs = new Map();
    await flush();
    expect(url()).toBe(OLD_URL);

    hide(dialog);
    await flush();
    await flush();
    expect(url()).toBe(NEW_URL);
  });

  it("does not follow an old rename of a device that was never listed", async () => {
    const page = await mountPage([living]);
    await finishRename(page);
    expect(url()).toBe(OLD_URL);
  });

  it("stays on a device that has the old name of another one", async () => {
    const page = await mountPage([kitchen, living]);
    page._firmwareJobs = jobMap(rename);
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("does not follow the rename of an earlier device with the same name", async () => {
    const page = await mountPage([kitchen, living]);
    // The job history can arrive after the devices.
    page._firmwareJobs = jobMap(rename);
    await flush();
    page._devices = [living];
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("does not follow a rename it only saw from another device's page", async () => {
    window.history.replaceState(null, "", "/device/porch.yaml");
    const page = await mountPage([kitchen, porch], "porch.yaml");
    page._firmwareJobs = jobMap({ ...rename, status: JobStatus.RUNNING });
    await flush();
    page._devices = [kitchen, living, porch];
    page._firmwareJobs = jobMap(rename);
    await flush();

    await navigate(OLD_URL);
    page.id = "kitchen.yaml";
    await flush();
    page._devices = [living, porch];
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("does not take a second device with the old name for the renamed one", async () => {
    const page = await mountPage([kitchen]);
    page._firmwareJobs = jobMap({ ...rename, status: JobStatus.RUNNING });
    await flush();
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);

    page._devices = [kitchen, living];
    await page._saveYaml();
    await flush();
    page._devices = [living];
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("follows when the job is done before the old device is gone", async () => {
    const page = await mountPage([kitchen]);
    page._firmwareJobs = jobMap({ ...rename, status: JobStatus.RUNNING });
    await flush();
    page._firmwareJobs = jobMap(rename);
    page._devices = [kitchen, living];
    await flush();
    expect(url()).toBe(OLD_URL);

    page._devices = [living];
    await flush();
    expect(url()).toBe(NEW_URL);
  });

  it("does not follow once another device has used the old name", async () => {
    const page = await mountPage([kitchen]);
    const install = makeFirmwareJob({
      job_id: "install",
      status: JobStatus.COMPLETED,
      created_at: "2026-03-01T00:00:00Z",
    });
    page._devices = [living];
    page._firmwareJobs = jobMap(install, rename);
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("stays when the renamed device is gone too", async () => {
    const page = await mountPage([kitchen]);
    page._devices = [];
    page._firmwareJobs = jobMap(rename);
    await flush();
    expect(url()).toBe(OLD_URL);
  });

  it("does not pull the user back once they are leaving", async () => {
    const page = await mountPage([kitchen]);
    const write = deferred<void>();
    vi.mocked(page._api.updateConfig).mockReturnValue(write.promise as never);
    page._yaml = "esphome:\n  name: kitchen\n  comment: mine\n";
    await finishRename(page);
    const saved = page._saveYaml();
    await flush();
    window.history.replaceState(null, "", "/");

    write.resolve();
    await saved;
    await flush();
    expect(url()).toBe("/");
  });

  it("lets the user leave while a section edit is still being written", async () => {
    const page = await mountPage([kitchen]);
    const edit = deferred<void>();
    page._activeSection = { lastFlushFailed: false, flushPending: () => edit.promise };
    const left = navigate("/");
    await finishRename(page);

    edit.resolve();
    expect(await left).toBe(true);
    await flush();
    expect(url()).toBe("/");
    expect(toast.info).not.toHaveBeenCalled();
  });
});
