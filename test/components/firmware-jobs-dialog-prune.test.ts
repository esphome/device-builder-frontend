/**
 * @vitest-environment happy-dom
 *
 * The prune entry point in the firmware-jobs dialog: confirm, queue the
 * job, follow it in the command dialog; a refused queue raises a toast.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/util/notify.js", () => ({
  notifySuccess: vi.fn(),
  notifyError: vi.fn(),
}));

import type { FirmwareJob } from "../../src/api/types/firmware-jobs.js";
import { ESPHomeFirmwareJobsDialog } from "../../src/components/firmware-jobs-dialog.js";
import { notifyError } from "../../src/util/notify.js";

beforeEach(() => {
  vi.clearAllMocks();
});

interface DialogInternals {
  _api: { firmwarePruneBuildEnv: ReturnType<typeof vi.fn> };
  _localize: (key: string, values?: Record<string, string | number>) => string;
  openPruneBuildEnv(): void;
  _onPruneConfirmed: () => Promise<void>;
}

function makeDialog() {
  const el = new ESPHomeFirmwareJobsDialog() as unknown as DialogInternals;
  el._localize = (key, values) => (values ? `${key}:${JSON.stringify(values)}` : key);
  const confirm = { open: vi.fn() };
  const followJob = vi.fn();
  // Shadow the @query getters with plain stubs — nothing renders here.
  Object.defineProperty(el, "_pruneConfirmDialog", { value: confirm });
  Object.defineProperty(el, "_commandDialog", { value: { followJob } });
  el._api = { firmwarePruneBuildEnv: vi.fn() };
  return { el, confirm, followJob };
}

describe("openPruneBuildEnv", () => {
  it("opens the confirm without queueing anything", () => {
    const { el, confirm } = makeDialog();
    el.openPruneBuildEnv();
    expect(confirm.open).toHaveBeenCalledTimes(1);
    expect(el._api.firmwarePruneBuildEnv).not.toHaveBeenCalled();
  });
});

describe("_onPruneConfirmed", () => {
  it("queues the prune job and follows it under the build environment label", async () => {
    const { el, followJob } = makeDialog();
    const job = {
      job_id: "prune-1",
      job_type: "prune_build_env",
      configuration: "",
    } as unknown as FirmwareJob;
    el._api.firmwarePruneBuildEnv.mockResolvedValue(job);

    await el._onPruneConfirmed();

    expect(el._api.firmwarePruneBuildEnv).toHaveBeenCalledTimes(1);
    expect(followJob).toHaveBeenCalledTimes(1);
    expect(followJob).toHaveBeenCalledWith(job, "firmware_jobs.build_env_label");
  });

  it("toasts the reason when the command is refused", async () => {
    const { el, followJob } = makeDialog();
    el._api.firmwarePruneBuildEnv.mockRejectedValue(
      new Error("esphome 2026.11.2 has no prune command")
    );

    await el._onPruneConfirmed();

    expect(followJob).not.toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalledTimes(1);
    const message = vi.mocked(notifyError).mock.calls[0][0] as string;
    expect(message).toContain("firmware_jobs.prune_failed");
    expect(message).toContain("esphome 2026.11.2 has no prune command");
  });
});
